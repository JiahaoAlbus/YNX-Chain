// These compile-time stubs are used only by the portable journal codec tests.
// Real Windows ACL and binding behavior must be verified on Windows.
namespace YNXDeveloper;
internal static class ProfileStorage { public static string Root => throw new System.PlatformNotSupportedException(); }
internal sealed class LocalWorkbenchPayload
{
    public string Extract(string value) => throw new System.PlatformNotSupportedException();
    public static void RequireCanonical(string value, bool directory) => throw new System.PlatformNotSupportedException();
    public static void RequireWithin(string value, string parent) => throw new System.PlatformNotSupportedException();
}
