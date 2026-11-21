using System;
using System.IO;

namespace YNXDeveloper;

internal static class WindowsTaskPathPolicy
{
    public static string Root => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YNXDeveloper");
    public static string LocalProjectsRoot => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YNXDeveloperLocalProjects");
    public static string ProfileRoot(string profile)
    {
        foreach (var root in new[] { Root, LocalProjectsRoot })
        {
            try { RequireWithin(profile, root); return root; } catch (IOException) { }
        }
        throw new IOException("Original task profile is outside this OS user's YNX directories.");
    }
    public static void RequireWithin(string path, string parent)
    {
        var full = Path.GetFullPath(path); var prefix = Path.GetFullPath(parent).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new IOException("Original task profile is outside this OS user's YNX directory.");
    }
    public static void RequireCanonical(string path, bool directory)
    {
        if (!Path.IsPathFullyQualified(path) || !Path.GetFullPath(path).Equals(path, StringComparison.OrdinalIgnoreCase)) throw new IOException("Canonical original task path required.");
        var flags = File.GetAttributes(path);
        if ((flags & FileAttributes.ReparsePoint) != 0 || ((flags & FileAttributes.Directory) != 0) != directory) throw new IOException("Original task path is a link or has the wrong type.");
        for (var parent = Path.GetDirectoryName(path); !string.IsNullOrEmpty(parent); parent = Path.GetDirectoryName(parent))
            if ((File.GetAttributes(parent) & FileAttributes.ReparsePoint) != 0) throw new IOException("Original task path ancestry contains a link.");
    }
}
