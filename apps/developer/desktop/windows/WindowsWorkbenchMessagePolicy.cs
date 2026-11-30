using System;

namespace YNXDeveloper;

// The workbench may request the native picker only for its current local
// document. A message cannot provide a filesystem path or select a project.
internal static class WindowsWorkbenchMessagePolicy
{
    internal static bool MayOpenFolder(bool active, bool ready, bool closing, bool sourceLocal, bool currentLocal, string? source, string? current, string? message) =>
        active && ready && !closing && sourceLocal && currentLocal && !string.IsNullOrEmpty(source) &&
        string.Equals(source, current, StringComparison.Ordinal) && string.Equals(message, "ynx-open-folder", StringComparison.Ordinal);
}
