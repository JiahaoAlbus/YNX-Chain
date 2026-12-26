using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Interop;
using System.Windows.Threading;

namespace YNXBrowser.Windows;

// A Window has an explicit owner HWND and its own focus scope above WebView2.
// It stays out of the taskbar and shares no search state between openings.
internal sealed class TabFinderWindow : Window
{
    readonly FrameworkElement anchor;
    bool closing;

    public TabFinderWindow(Window owner, FrameworkElement anchor, UIElement content)
    {
        Owner = owner;
        this.anchor = anchor;
        Title = "查找标签页 · YNX Browser";
        AutomationProperties.SetAutomationId(this, "YNXTabFinderWindow");
        ShowInTaskbar = false;
        ResizeMode = ResizeMode.NoResize;
        WindowStyle = WindowStyle.None;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        SizeToContent = SizeToContent.Height;
        Width = 336;
        Content = content;
        Loaded += (_, _) => PlaceByTabs();
        SizeChanged += (_, _) => PlaceByTabs();
        DpiChanged += (_, _) => PlaceByTabs();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PixelPoint { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct PixelRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct MonitorInfo
    {
        public uint Size;
        public PixelRect Monitor, Work;
        public uint Flags;
    }

    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(PixelPoint point, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out PixelRect rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

    void PlaceByTabs()
    {
        if (closing || !IsLoaded || !anchor.IsLoaded) return;
        IntPtr window = new WindowInteropHelper(this).Handle;
        if (window == IntPtr.Zero || !GetWindowRect(window, out var rect)) return;
        var corner = anchor.PointToScreen(new Point(anchor.ActualWidth, anchor.ActualHeight + 3));
        var point = new PixelPoint { X = (int)Math.Round(corner.X), Y = (int)Math.Round(corner.Y) };
        var info = new MonitorInfo { Size = (uint)Marshal.SizeOf<MonitorInfo>() };
        if (!GetMonitorInfo(MonitorFromPoint(point, 2), ref info)) return; // nearest monitor, including negative coordinates
        int width = Math.Min(rect.Right - rect.Left, info.Work.Right - info.Work.Left);
        int height = Math.Min(rect.Bottom - rect.Top, info.Work.Bottom - info.Work.Top);
        if (width <= 0 || height <= 0) return;
        int x = Math.Clamp(point.X - width, info.Work.Left, info.Work.Right - width);
        int y = Math.Clamp(point.Y, info.Work.Top, info.Work.Bottom - height);
        if (rect.Left != x || rect.Top != y || rect.Right - rect.Left != width || rect.Bottom - rect.Top != height)
            SetWindowPos(window, IntPtr.Zero, x, y, width, height, 0x14); // preserve z-order and activation
    }

    protected override void OnDeactivated(EventArgs e)
    {
        base.OnDeactivated(e);
        if (closing) return;
        Dispatcher.InvokeAsync(() => { if (!closing && IsVisible && !IsActive) Close(); }, DispatcherPriority.Input);
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        closing = true;
        base.OnClosing(e);
        if (e.Cancel) closing = false;
    }

    protected override void OnClosed(EventArgs e)
    {
        Content = null;
        base.OnClosed(e);
    }
}
