using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;

namespace YNXBrowser.Windows;

public partial class MainWindow
{
    // ContextMenu provides a separate popup HWND above the WebView2 child.
    // Keep its native keyboard, dismissal and focus handling. The existing
    // tab actions always open a blank tab, never the current page or draft.
    void OpenModeMenu(object sender, RoutedEventArgs e)
    {
        if (closedWindow || sender is not Button button || !button.IsLoaded ||
            button.ContextMenu is not { } menu || menu.IsOpen)
            return;

        menu.PlacementTarget = button;
        menu.Placement = PlacementMode.Custom;
        menu.CustomPopupPlacementCallback = AlignModeMenu;
        menu.IsOpen = true;
    }

    static CustomPopupPlacement[] AlignModeMenu(Size popup, Size anchor, Point offset)
    {
        double right = anchor.Width - popup.Width + offset.X;
        return new[]
        {
            new CustomPopupPlacement(new Point(right, anchor.Height + 4 + offset.Y), PopupPrimaryAxis.Horizontal),
            new CustomPopupPlacement(new Point(right, -popup.Height - 4 + offset.Y), PopupPrimaryAxis.Horizontal)
        };
    }
}
