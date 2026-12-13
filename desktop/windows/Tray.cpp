#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <sddl.h>
#include <string>
#include <string_view>
#include <vector>

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "advapi32.lib")

namespace {
using std::wstring;
using std::string_view;

constexpr wchar_t Product[] = L"PTPP MCP";
constexpr wchar_t RunKey[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr wchar_t RunName[] = L"PTPP-MCP";
constexpr wchar_t ImportVar[] = L"PTPP_MCP_IMPORT_ENV";
constexpr UINT TrayMessage = WM_APP + 1;
enum Action : UINT { Open = 1, Start, Stop, Restart, Startup, Quit };
enum class State { Pending, Ready, Stopped, Busy, Failed };

struct Handle {
    HANDLE value = nullptr;
    explicit Handle(HANDLE handle = nullptr) : value(handle) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() { reset(); }
    explicit operator bool() const { return value && value != INVALID_HANDLE_VALUE; }
    void reset() { if (*this) CloseHandle(value); value = nullptr; }
};

wstring userSid() {
    Handle token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value)) return {};
    DWORD size = 0;
    GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
    std::vector<BYTE> data(size);
    if (!GetTokenInformation(token.value, TokenUser, data.data(), size, &size)) return {};
    LPWSTR text = nullptr;
    if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &text)) return {};
    wstring sid(text);
    LocalFree(text);
    return sid;
}

// Only accept the worker's single-use management URL. Never pass arbitrary
// output (or the user's import path) to the default handler.
bool managementUrl(string_view url) {
    constexpr string_view prefix = "http://127.0.0.1:";
    if (url.substr(0, prefix.size()) != prefix) return false;
    url.remove_prefix(prefix.size());
    auto split = url.find("/#");
    if (!split || split > 5 || url[0] == '0' || url.size() != split + 34) return false;
    unsigned port = 0;
    for (char c : url.substr(0, split)) {
        if (c < '0' || c > '9') return false;
        port = port * 10 + (c - '0');
    }
    return port <= 65535 && url.substr(split + 2).find_first_not_of(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") == string_view::npos;
}

class Tray {
    const wstring root, startupCommand;
    HWND window = nullptr;
    NOTIFYICONDATAW icon{};
    const UINT taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
    const wchar_t* status = L"正在启动服务";
    Handle child, input, output;
    std::string buffer;
    State state = State::Pending;
    bool openRequested, waiting = false, stopping = false, importing = false;
    unsigned recoveries = 0;
    ULONGLONG startedAt = 0, retryAt = 0, quitAt = 0;

    void display(const wchar_t* text, DWORD operation = NIM_MODIFY) {
        status = text;
        icon.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        swprintf_s(icon.szTip, L"%s · %s", Product, text);
        Shell_NotifyIconW(operation, &icon);
    }
    void notice(const wchar_t* message) {
        icon.uFlags = NIF_INFO;
        icon.dwInfoFlags = NIIF_WARNING;
        wcscpy_s(icon.szInfoTitle, Product);
        wcscpy_s(icon.szInfo, message);
        Shell_NotifyIconW(NIM_MODIFY, &icon);
    }
    bool startupEnabled() const {
        wchar_t value[32768];
        DWORD size = sizeof(value);
        return RegGetValueW(HKEY_CURRENT_USER, RunKey, RunName, RRF_RT_REG_SZ, nullptr, value, &size)
            == ERROR_SUCCESS && !_wcsicmp(value, startupCommand.c_str());
    }
    void toggleStartup() {
        LSTATUS result = startupEnabled()
            ? RegDeleteKeyValueW(HKEY_CURRENT_USER, RunKey, RunName)
            : RegSetKeyValueW(HKEY_CURRENT_USER, RunKey, RunName, REG_SZ, startupCommand.c_str(),
                static_cast<DWORD>((startupCommand.size() + 1) * sizeof(wchar_t)));
        if (result != ERROR_SUCCESS) notice(L"无法修改当前用户的开机启动设置。");
    }

    bool spawn(const wstring& import) {
        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        Handle stdinRead, stdoutWrite;
        Handle nullDevice(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
            &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
        if (!nullDevice || !CreatePipe(&stdinRead.value, &input.value, &sa, 0)
            || !SetHandleInformation(input.value, HANDLE_FLAG_INHERIT, 0)
            || !CreatePipe(&output.value, &stdoutWrite.value, &sa, 0)
            || !SetHandleInformation(output.value, HANDLE_FLAG_INHERIT, 0)) return false;
        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = stdinRead.value;
        si.hStdOutput = stdoutWrite.value;
        si.hStdError = nullDevice.value;
        PROCESS_INFORMATION pi{};
        const wstring node = root + L"runtime\\node.exe";
        wstring command = L"\"" + node + L"\" app/desktop.js";
        // Import is explicitly requested for the first launch only. Neither
        // recovery nor opening a browser should inherit it.
        if (!import.empty() && !SetEnvironmentVariableW(ImportVar, import.c_str())) return false;
        BOOL ok = CreateProcessW(node.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW,
            nullptr, root.c_str(), &si, &pi);
        if (!import.empty()) SetEnvironmentVariableW(ImportVar, nullptr);
        if (!ok) return false;
        CloseHandle(pi.hThread);
        child.value = pi.hProcess;
        return true;
    }
    void launch(const wstring& import = {}) {
        retryAt = 0;
        state = State::Pending;
        stopping = waiting = false;
        importing = !import.empty();
        buffer.clear();
        if (!spawn(import)) {
            input.reset();
            output.reset();
            display(L"服务未启动");
            notice(L"无法启动本地服务，请检查安装目录中的运行时和应用文件。");
            return;
        }
        startedAt = GetTickCount64();
        display(L"正在启动服务");
    }
    void send(string_view command) {
        DWORD written;
        if (input) WriteFile(input.value, command.data(), static_cast<DWORD>(command.size()), &written, nullptr);
    }
    void openPage() {
        if (quitAt || waiting) return;
        if (!child || state == State::Pending) {
            openRequested = true;
            if (!child && !retryAt) notice(L"请先在托盘菜单中启动服务。");
            return;
        }
        openRequested = false;
        waiting = true;
        send("OPEN\n");
    }
    void receive(string_view line) {
        if (line.substr(0, 4) == "URL ") {
            if (!waiting) return;
            waiting = false;
            line.remove_prefix(4);
            if (!managementUrl(line)) {
                notice(L"管理页地址无效，请重启服务后重试。");
                return;
            }
            wstring url(line.begin(), line.end());
            if (reinterpret_cast<INT_PTR>(ShellExecuteW(window, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL)) <= 32)
                notice(L"无法打开管理页，请检查 Windows 默认浏览器设置。");
            return;
        }
        if (line == "READY") {
            state = State::Ready;
            display(L"服务运行中");
        } else if (line == "STOPPED") {
            state = State::Stopped;
            display(L"服务已停止");
        } else if (line == "BUSY") {
            state = State::Busy;
            display(L"服务端口被占用");
            notice(L"端口已被占用，请打开管理页检查端口或修改设置。");
        } else if (line == "ERROR") {
            state = State::Failed;
            display(L"启动失败");
            notice(L"启动失败，请检查配置或在托盘菜单中重新启动。");
        } else return;
        stopping = state == State::Stopped;
        importing = false;
        if (openRequested && WaitForSingleObject(child.value, 0) == WAIT_TIMEOUT) openPage();
    }

    // Never block the window thread on a partial line. Read before checking
    // exit so an ERROR immediately followed by EOF suppresses crash recovery.
    void drain() {
        DWORD available, count;
        char data[512];
        while (PeekNamedPipe(output.value, nullptr, 0, nullptr, &available, nullptr) && available) {
            if (!ReadFile(output.value, data, sizeof(data), &count, nullptr) || !count) break;
            for (DWORD i = 0; i < count; ++i) {
                if (data[i] == '\n') {
                    if (!buffer.empty() && buffer.back() == '\r') buffer.pop_back();
                    if (buffer.size() <= 128) receive(buffer);
                    buffer.clear();
                } else if (buffer.size() <= 128) buffer.push_back(data[i]);
            }
        }
    }
    void release() {
        input.reset();
        output.reset();
        // Never look up or terminate a process by name or by listening port.
        if (child && WaitForSingleObject(child.value, 0) == WAIT_TIMEOUT) {
            TerminateProcess(child.value, 1);
            WaitForSingleObject(child.value, 1000);
        }
        child.reset();
    }
    void update() {
        ULONGLONG now = GetTickCount64();
        if (quitAt) {
            if (!child || WaitForSingleObject(child.value, 0) == WAIT_OBJECT_0 || now >= quitAt)
                PostQuitMessage(0);
            return;
        }
        if (!child) {
            if (retryAt && now >= retryAt) launch();
            return;
        }
        const bool exited = WaitForSingleObject(child.value, 0) == WAIT_OBJECT_0;
        drain();
        if (!exited && (state != State::Pending || now - startedAt < 30000)) return;
        openRequested = openRequested || waiting;
        waiting = false;
        release();
        if (state == State::Failed || importing || stopping) {
            display(stopping ? L"服务已停止" : L"请检查配置后手动启动");
            return;
        }
        if (now - startedAt >= 60000) recoveries = 0;
        if (recoveries >= 3) {
            display(L"自动重启已暂停");
            notice(L"服务连续退出，请检查安装文件和配置后手动启动。");
            return;
        }
        retryAt = now + (1000ULL << recoveries++);
        display(L"服务异常退出，即将重启");
    }
    void quit() {
        if (quitAt) return;
        quitAt = GetTickCount64() + 5000;
        display(L"正在退出");
        send("QUIT\n");
        input.reset();
    }
    void menu() {
        if (quitAt) return;
        HMENU popup = CreatePopupMenu();
        if (!popup) return;
        auto item = [popup](Action id, const wchar_t* text, bool enabled, bool checked = false) {
            AppendMenuW(popup, MF_STRING | (enabled ? MF_ENABLED : MF_GRAYED) |
                (checked ? MF_CHECKED : MF_UNCHECKED), id, text);
        };
        AppendMenuW(popup, MF_STRING | MF_GRAYED, 0, status);
        item(Open, L"打开管理页", !!child);
        SetMenuDefaultItem(popup, Open, FALSE);
        AppendMenuW(popup, MF_SEPARATOR, 0, nullptr);
        item(Start, L"启动服务", !child || (state != State::Pending && state != State::Ready));
        item(Stop, L"停止服务", child && state == State::Ready);
        item(Restart, L"重启服务", !child || state != State::Pending);
        AppendMenuW(popup, MF_SEPARATOR, 0, nullptr);
        item(Startup, L"登录 Windows 时启动", true, startupEnabled());
        AppendMenuW(popup, MF_SEPARATOR, 0, nullptr);
        item(Quit, L"退出并停止服务", true);
        POINT p{};
        GetCursorPos(&p);
        SetForegroundWindow(window);
        UINT action = TrackPopupMenu(popup, TPM_RETURNCMD | TPM_RIGHTBUTTON, p.x, p.y, 0, window, nullptr);
        DestroyMenu(popup);
        PostMessageW(window, WM_NULL, 0, 0);
        if (quitAt) return;
        switch (action) {
        case Open: openPage(); break;
        case Startup: toggleStartup(); break;
        case Quit: quit(); break;
        case Start: case Stop: case Restart:
            if (!child) { recoveries = 0; launch(); break; }
            stopping = action == Stop;
            state = State::Pending;
            startedAt = GetTickCount64();
            display(stopping ? L"正在停止服务" : action == Restart ? L"正在重启服务" : L"正在启动服务");
            send(stopping ? "STOP\n" : action == Restart ? "RESTART\n" : "START\n");
            break;
        }
    }
    static LRESULT CALLBACK windowProc(HWND hwnd, UINT message, WPARAM wp, LPARAM lp) {
        auto self = reinterpret_cast<Tray*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
        if (self) {
            if (message == TrayMessage) {
                if (lp == WM_RBUTTONUP || lp == WM_CONTEXTMENU) self->menu();
                else if (lp == WM_LBUTTONDBLCLK || lp == NIN_BALLOONUSERCLICK) self->openPage();
                return 0;
            }
            if (message == self->taskbarCreated) { self->display(self->status, NIM_ADD); return 0; }
            if (message == WM_CLOSE) { self->quit(); return 0; }
            if (message == WM_ENDSESSION && wp) self->quit();
        }
        return DefWindowProcW(hwnd, message, wp, lp);
    }

public:
    Tray(const wstring& exe, bool show)
        : root(exe.substr(0, exe.rfind(L'\\') + 1)), startupCommand(L"\"" + exe + L"\" --background"), openRequested(show) {}
    int run(HINSTANCE module, HANDLE show, HANDLE quitSignal, const wstring& import) {
        WNDCLASSW klass{};
        klass.hInstance = module;
        klass.lpszClassName = L"PTPP-MCP-Tray";
        klass.lpfnWndProc = windowProc;
        if (!RegisterClassW(&klass)) return 1;
        window = CreateWindowW(klass.lpszClassName, Product, 0, 0, 0, 0, 0, nullptr, nullptr, module, nullptr);
        if (!window) return 1;
        SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
        icon.cbSize = sizeof(icon);
        icon.hWnd = window;
        icon.uID = 1;
        icon.uCallbackMessage = TrayMessage;
        icon.hIcon = LoadIconW(module, MAKEINTRESOURCEW(101));
        if (!icon.hIcon) icon.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
        display(status, NIM_ADD);
        launch(import);
        MSG msg{};
        bool running = true;
        while (running) {
            HANDLE events[] = {quitSignal, show, child.value};
            // Idle workers only need two pipe checks per second. Exit, menu
            // messages and explicit opens wake the tray immediately.
            DWORD timeout = (waiting || state == State::Pending || quitAt) ? 80 : 500;
            DWORD signal = MsgWaitForMultipleObjectsEx(child ? 3 : 2, events, timeout, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            if (signal == WAIT_OBJECT_0 || signal == WAIT_FAILED) quit();
            if (signal == WAIT_OBJECT_0 + 1) openPage();
            update();
            while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
                if (msg.message == WM_QUIT) { running = false; break; }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        release();
        Shell_NotifyIconW(NIM_DELETE, &icon);
        DestroyWindow(window);
        return 0;
    }
};
} // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    bool background = false, exitOnly = false;
    wstring import;
    int count = 0;
    LPWSTR* args = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!args) return 2;
    for (int i = 1; i < count; ++i) {
        std::wstring_view flag(args[i]);
        if (flag == L"--open") background = false;
        else if (flag == L"--background") background = true;
        else if (flag == L"--exit") exitOnly = true;
        else if (flag == L"--import-env" && import.empty() && ++i < count) {
            DWORD attributes = GetFileAttributesW(args[i]);
            if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY)) return 2;
            wchar_t path[32768];
            DWORD size = GetFullPathNameW(args[i], ARRAYSIZE(path), path, nullptr);
            if (!size || size >= ARRAYSIZE(path)) return 2;
            import.assign(path, size);
        } else return 2;
    }
    LocalFree(args);
    if (exitOnly && !import.empty()) return 2;
    SetEnvironmentVariableW(ImportVar, nullptr);
    wstring sid = userSid();
    if (sid.empty()) return 1;
    wstring name = L"Local\\PTPP-MCP-" + sid;
    Handle show(CreateEventW(nullptr, FALSE, FALSE, (name + L"-open").c_str()));
    Handle quit(CreateEventW(nullptr, FALSE, FALSE, (name + L"-exit").c_str()));
    Handle mutex(CreateMutexW(nullptr, FALSE, name.c_str()));
    if (!show || !quit || !mutex) return 1;
    DWORD ownership = WaitForSingleObject(mutex.value, 0);
    if (ownership == WAIT_TIMEOUT) {
        if (!import.empty()) return 3;
        if (exitOnly) SetEvent(quit.value);
        else if (!background) SetEvent(show.value);
        return 0;
    }
    if (ownership != WAIT_OBJECT_0 && ownership != WAIT_ABANDONED) return 1;
    wchar_t exe[32768];
    DWORD size = GetModuleFileNameW(nullptr, exe, ARRAYSIZE(exe));
    int result = exitOnly ? 0 : !size || size >= ARRAYSIZE(exe) ? 1
        : Tray(wstring(exe, size), !background).run(instance, show.value, quit.value, import);
    ReleaseMutex(mutex.value);
    return result;
}
