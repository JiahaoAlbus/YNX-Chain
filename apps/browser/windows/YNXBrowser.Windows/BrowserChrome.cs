using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace YNXBrowser.Windows;

public partial class MainWindow
{
    // Only the first layout of this top-level window is eligible. Moving
    // between monitors or resizing later remains entirely user-controlled.
    bool measuredStartup;
    [StructLayout(LayoutKind.Sequential)]
    struct StartupRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct StartupMonitor
    {
        public uint Size;
        public StartupRect Monitor, Work;
        public uint Flags;
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW", ExactSpelling = true)]
    static extern bool GetMonitorInfo(IntPtr monitor, ref StartupMonitor info);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern bool GetWindowRect(IntPtr window, out StartupRect rect);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern uint GetDpiForWindow(IntPtr window);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("user32.dll", ExactSpelling = true)]
    static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

    internal static (int X, int Y, int Width, int Height) InitialFrame(
        (int X, int Y, int Width, int Height) current,
        (int X, int Y, int Width, int Height) work,
        uint dpi, double minWidth, double minHeight)
    {
        // Both rectangles are physical pixels, including negative monitor
        // origins and the taskbar inset. Only the WPF minimums are in DIPs.
        if (dpi == 0 || current.Width <= 0 || current.Height <= 0 || work.Width <= 0 || work.Height <= 0)
            return current;
        int width = Math.Min(current.Width, Math.Max(work.Width, (int)Math.Ceiling(minWidth * dpi / 96)));
        int height = Math.Min(current.Height, Math.Max(work.Height, (int)Math.Ceiling(minHeight * dpi / 96)));
        return (Math.Clamp(current.X, work.X, work.X + Math.Max(0, work.Width - width)),
                Math.Clamp(current.Y, work.Y, work.Y + Math.Max(0, work.Height - height)), width, height);
    }

    void FitFirstWindow()
    {
        if (measuredStartup || closedWindow) return;
        measuredStartup = true;
        if (WindowState != WindowState.Normal) return;
        var window = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        if (window == IntPtr.Zero || !GetWindowRect(window, out var rect)) return;
        const uint nearest = 2;
        var monitor = MonitorFromWindow(window, nearest);
        var info = new StartupMonitor { Size = (uint)Marshal.SizeOf<StartupMonitor>() };
        if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return;
        var work = info.Work;
        var current = (rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
        var fit = InitialFrame(current, (work.Left, work.Top, work.Right - work.Left, work.Bottom - work.Top),
                               GetDpiForWindow(window), MinWidth, MinHeight);
        if (fit == current) return;
        const uint noZOrder = 0x4, noActivate = 0x10, noOwnerZOrder = 0x200;
        SetWindowPos(window, IntPtr.Zero, fit.X, fit.Y, fit.Width, fit.Height,
                     noZOrder | noActivate | noOwnerZOrder);
    }

    // Reflow the existing controls in place. Do not rebuild a focused editor,
    // replace its IME session, or bind a second copy of the active tab's draft.
    void ArrangeNavigation(object sender, SizeChangedEventArgs e)
    {
        if (!e.WidthChanged) return;
        double width = e.NewSize.Width; // client DIPs after the toolbar margins
        bool stacked = width < 720;
        Grid.SetRow(AddressSurface, stacked ? 1 : 0);
        Grid.SetColumn(AddressSurface, stacked ? 0 : 1);
        Grid.SetColumnSpan(AddressSurface, stacked ? 3 : 1);
        KeyboardNavigation.SetTabIndex(AddressSurface, stacked ? 2 : 1);
        KeyboardNavigation.SetTabIndex(PageActions, stacked ? 1 : 2);
        AddressSurface.Margin = stacked ? new Thickness(0, 5, 0, 0) : new Thickness(0);
        // In the intermediate width range give the address text priority.
        OnceCaption.Visibility = stacked || width >= 900 ? Visibility.Visible : Visibility.Collapsed;
        DownloadsCaption.Visibility = stacked || width >= 980 ? Visibility.Visible : Visibility.Collapsed;
        Identity.MaxWidth = width < 720 ? 156 : 310;
        // Long validation text must wrap before it squeezes either editor out.
        OnceHint.MaxWidth = stacked ? 130 : 300;
        TemplateCaption.Visibility = stacked ? Visibility.Collapsed : Visibility.Visible;
        // Keep a usable page beside the guide. At narrow widths dock below it,
        // without reparenting the WebView or losing the reader's scroll offset.
        bool below = width < 880;
        DockPanel.SetDock(VmHelpPanel, below ? Dock.Bottom : Dock.Right);
        VmHelpPanel.Width = below ? double.NaN : 356;
        VmHelpPanel.Height = below ? 176 : double.NaN;
    }
}
