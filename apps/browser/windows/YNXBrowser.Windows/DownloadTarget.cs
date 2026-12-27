using System;
using System.IO;
using System.Security;

namespace YNXBrowser.Windows;

internal static class DownloadTarget
{
    // WebView2 writes to ResultFilePath itself. A path selected by the
    // application must be rooted, name a new file and preserve the suffix.
    internal static bool Fresh(string proposed, string chosen)
    {
        if (string.IsNullOrWhiteSpace(chosen) || !Path.IsPathFullyQualified(chosen) ||
            chosen.StartsWith(@"\\", StringComparison.Ordinal)) return false;
        try
        {
            var path = Path.GetFullPath(chosen);
            var name = Path.GetFileName(path);
            if (!string.Equals(path, chosen, StringComparison.Ordinal) ||
                name.Length == 0 || name.EndsWith(' ') || name.EndsWith('.') ||
                name.Contains(':') || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                !string.Equals(Path.GetExtension(proposed), Path.GetExtension(name),
                               StringComparison.OrdinalIgnoreCase) ||
                !Directory.Exists(Path.GetDirectoryName(path))) return false;
            foreach (char c in path)
                if (char.IsControl(c) || c is '\u061c' or '\u200e' or '\u200f'
                     or (>= '\u202a' and <= '\u202e') or (>= '\u2066' and <= '\u2069')) return false;
            try { _ = File.GetAttributes(path); return false; }
            catch (FileNotFoundException) { return true; }
        }
        catch (Exception error) when (error is ArgumentException or IOException or SecurityException
                                      or UnauthorizedAccessException or NotSupportedException)
        {
            return false;
        }
    }
}
