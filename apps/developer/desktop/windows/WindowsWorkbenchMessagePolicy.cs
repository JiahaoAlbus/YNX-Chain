using System;

namespace YNXDeveloper;

// The workbench may request the native picker only for its current local
// document. A message cannot provide a filesystem path or select a project.
internal static class WindowsWorkbenchMessagePolicy
{
    internal static bool TryFolderRequest(string? message, out string requestId)
    {
        requestId = "";
        const string prefix = "ynx-open-folder:";
        if (message == null || !message.StartsWith(prefix, StringComparison.Ordinal)) return false;
        var value = message[prefix.Length..];
        if (!Guid.TryParseExact(value, "D", out var id) || id.ToString("D") != value || value[14] != '4' || "89ab".IndexOf(value[19]) < 0) return false;
        requestId = value;
        return true;
    }
    internal static bool MayOpenFolder(bool active, bool ready, bool closing, bool sourceLocal, bool currentLocal, string? source, string? current, string? message) =>
        active && ready && !closing && sourceLocal && currentLocal && !string.IsNullOrEmpty(source) &&
        string.Equals(source, current, StringComparison.Ordinal) && TryFolderRequest(message, out _);
}
