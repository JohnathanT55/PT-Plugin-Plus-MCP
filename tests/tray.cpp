// Compile with tests/tray.mjs. This executable never enters wWinMain, changes
// the user's Run key, creates an icon, or sends a link to the real browser.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <cassert>
#include <cstdio>
#include <string>

namespace {
std::wstring saved;
int notices = 0, pageRequests = 0;
bool registryWritable = true;
void checkTarget(HKEY key, LPCWSTR subkey, LPCWSTR name) {
    assert(key == HKEY_CURRENT_USER);
    assert(wcscmp(subkey, L"Software\\Microsoft\\Windows\\CurrentVersion\\Run") == 0);
    assert(wcscmp(name, L"PTPP-MCP") == 0);
}
LSTATUS fakeRead(HKEY key, LPCWSTR subkey, LPCWSTR name, DWORD flags, LPDWORD, PVOID data, LPDWORD size) {
    checkTarget(key, subkey, name);
    assert(flags == RRF_RT_REG_SZ);
    if (saved.empty()) return ERROR_FILE_NOT_FOUND;
    auto bytes = static_cast<DWORD>((saved.size() + 1) * sizeof(wchar_t));
    assert(*size >= bytes);
    memcpy(data, saved.c_str(), bytes);
    *size = bytes;
    return ERROR_SUCCESS;
}
LSTATUS fakeWrite(HKEY key, LPCWSTR subkey, LPCWSTR name, DWORD type, LPCVOID data, DWORD bytes) {
    checkTarget(key, subkey, name);
    if (!registryWritable) return ERROR_ACCESS_DENIED;
    assert(type == REG_SZ);
    saved.assign(static_cast<LPCWSTR>(data));
    assert(bytes == (saved.size() + 1) * sizeof(wchar_t));
    return ERROR_SUCCESS;
}
LSTATUS fakeDelete(HKEY key, LPCWSTR subkey, LPCWSTR name) {
    checkTarget(key, subkey, name);
    if (!registryWritable) return ERROR_ACCESS_DENIED;
    assert(!saved.empty());
    saved.clear();
    return ERROR_SUCCESS;
}
BOOL fakeIcon(DWORD, NOTIFYICONDATAW* data) {
    if (data->uFlags & NIF_INFO) ++notices;
    return TRUE;
}
HINSTANCE fakeBrowser(HWND, LPCWSTR, LPCWSTR, LPCWSTR, LPCWSTR, int) {
    ++pageRequests;
    return reinterpret_cast<HINSTANCE>(static_cast<INT_PTR>(33));
}
}
#define RegGetValueW fakeRead
#define RegSetKeyValueW fakeWrite
#define RegDeleteKeyValueW fakeDelete
#define Shell_NotifyIconW fakeIcon
#define ShellExecuteW fakeBrowser
#include "Tray.fixture.inc"

template<typename Condition>
void pump(Tray& tray, Condition ready) {
    auto limit = GetTickCount64() + 14000;
    do {
        tray.update();
        if (ready()) return;
        Sleep(25);
    } while (GetTickCount64() < limit);
    assert(false && "tray state timeout");
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 3 || !GetEnvironmentVariableW(L"PTPP_MCP_DATA_DIR", nullptr, 0)) return 2;
    Tray sample(L"C:\\应用 程序\\PTPP MCP\\PTPP-MCP.exe", false);
    assert(!sample.startupEnabled());
    sample.toggleStartup();
    assert(sample.startupEnabled());
    assert(saved == L"\"C:\\应用 程序\\PTPP MCP\\PTPP-MCP.exe\" --background");
    Tray moved(L"D:\\PTPP-MCP.exe", false);
    assert(!moved.startupEnabled());
    moved.toggleStartup();
    assert(moved.startupEnabled());
    assert(!sample.startupEnabled());
    registryWritable = false;
    moved.toggleStartup();
    assert(moved.startupEnabled() && notices == 1);
    registryWritable = true;
    moved.toggleStartup();
    assert(!moved.startupEnabled() && saved.empty());
    puts("PASS simulated HKCU startup on/off, quoted Unicode path, relocation and denied write");

    Tray tray(argv[1], false);
    tray.launch(argv[2]);
    pump(tray, [&] { return tray.state == State::Ready; });
    assert(!GetEnvironmentVariableW(ImportVar, nullptr, 0));
    assert(pageRequests == 0);
    tray.openPage();
    tray.openPage();
    pump(tray, [&] { return pageRequests == 1; });
    assert(!tray.waiting);
    puts("PASS background launch, single import and coalesced open request");

    for (unsigned i = 0; i < 4; ++i) {
        const auto crash = GetTickCount64();
        // The handle belongs to the child created above, never a named process.
        assert(TerminateProcess(tray.child.value, 1));
        pump(tray, [&] { return !tray.child; });
        if (i < 3) {
            const auto backoff = 1000ULL << i;
            assert(tray.recoveries == i + 1);
            assert(tray.retryAt >= crash + backoff && tray.retryAt <= GetTickCount64() + backoff);
            pump(tray, [&] { return tray.child && tray.state == State::Ready; });
            assert(GetTickCount64() >= crash + backoff);
        }
    }
    assert(!tray.retryAt && tray.recoveries == 3);
    assert(wcscmp(tray.status, L"自动重启已暂停") == 0);
    puts("PASS actual isolated worker crashes, 1/2/4 second recovery, fourth crash paused");

    tray.recoveries = 0;
    tray.launch();
    pump(tray, [&] { return tray.state == State::Ready; });
    tray.send("STOP\n");
    pump(tray, [&] { return tray.state == State::Stopped; });
    tray.send("QUIT\n");
    pump(tray, [&] { return !tray.child; });
    assert(!tray.retryAt && tray.stopping);
    tray.launch(argv[2]); // A second import cannot overwrite a saved profile.
    pump(tray, [&] { return !tray.child; });
    assert(tray.state == State::Failed && !tray.retryAt);
    tray.launch();
    pump(tray, [&] { return tray.state == State::Ready; });
    tray.quit();
    assert(WaitForSingleObject(tray.child.value, 5000) == WAIT_OBJECT_0);
    DWORD exitCode;
    assert(GetExitCodeProcess(tray.child.value, &exitCode) && !exitCode);
    tray.release();
    puts("PASS manual recovery, stopped worker stays stopped, duplicate import suppressed, clean quit");
}
