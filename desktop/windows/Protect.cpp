#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include <cwchar>
#include <vector>

// A short-lived helper. The parent passes the payload over anonymous pipes,
// never via a command-line argument, temporary plaintext file or log entry.
int wmain(int argc, wchar_t** argv) {
    if (argc != 2) return 2;
    const bool seal = std::wcscmp(argv[1], L"seal") == 0;
    if (!seal && std::wcscmp(argv[1], L"open") != 0) return 2;

    std::vector<BYTE> buffer(128 * 1024);
    DWORD used = 0;
    while (used < buffer.size()) {
        DWORD count = 0;
        if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), buffer.data() + used,
                      static_cast<DWORD>(buffer.size()) - used, &count, nullptr)) {
            if (GetLastError() == ERROR_BROKEN_PIPE) break;
            return 1;
        }
        if (!count) break;
        used += count;
    }
    if (!used || used == buffer.size()) return 1;

    DATA_BLOB input{ used, buffer.data() }, output{};
    const BOOL ok = seal
        ? CryptProtectData(&input, L"PTPP MCP", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output)
        : CryptUnprotectData(&input, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output);
    SecureZeroMemory(buffer.data(), used);
    if (!ok) return 1;
    DWORD written = 0;
    const BOOL sent = WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), output.pbData, output.cbData, &written, nullptr);
    SecureZeroMemory(output.pbData, output.cbData);
    LocalFree(output.pbData);
    return sent && written == output.cbData ? 0 : 1;
}
