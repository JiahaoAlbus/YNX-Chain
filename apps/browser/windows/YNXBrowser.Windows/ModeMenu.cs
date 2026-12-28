using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;

namespace YNXBrowser.Windows;

public partial class MainWindow
{
    Guid? keyboardMenuTab;
    bool escapeToNetworkButton;

    // ContextMenu provides a separate popup HWND above the WebView2 child.
    // Keep its native keyboard, dismissal and focus handling. The existing
    // tab actions always open a blank tab, never the current page or draft.
    void OpenModeMenu(object sender, RoutedEventArgs e)
    {
        if (closedWindow || sender is not Button button || !button.IsLoaded ||
            button.ContextMenu is not { } menu || menu.IsOpen)
            return;

        keyboardMenuTab = IsActive && button.IsKeyboardFocused ? active?.State.Id : null;
        menu.PlacementTarget = button;
        menu.Placement = PlacementMode.Custom;
        menu.CustomPopupPlacementCallback = AlignModeMenu;
        menu.IsOpen = true;
    }

    void NetworkMenuOpened(object sender, RoutedEventArgs e)
    {
        escapeToNetworkButton = false;
        // Also cover the native context menu opened via Shift+F10 or a right
        // click. A late controller must not move focus out of this popup.
        networkFocusRequests++;
        focusGeneration++;
    }

    void NetworkMenuKey(object sender, KeyEventArgs e)
    {
        // Let WPF process Escape. Only remember a dismissal of this menu,
        // never a command selection or a switch to a different window.
        escapeToNetworkButton = e.Key == Key.Escape && Keyboard.Modifiers == ModifierKeys.None &&
            IsActive && keyboardMenuTab != null && active?.State.Id == keyboardMenuTab;
    }

    void NetworkMenuClosed(object sender, RoutedEventArgs e)
    {
        bool restore = escapeToNetworkButton && keyboardMenuTab == active?.State.Id;
        keyboardMenuTab = null;
        escapeToNetworkButton = false;
        if (!restore || closedWindow || clearing || !IsActive || FinderIsOpen ||
            sender is not ContextMenu menu || menu.IsOpen || !NetworkModeButton.IsVisible ||
            !NetworkModeButton.IsEnabled || NetworkModeButton.IsKeyboardFocused) return;
        // Prefer the native return target. If WPF released focus entirely
        // or still has it in this retiring popup, keep the button operable.
        if (Keyboard.FocusedElement == null || ReferenceEquals(Keyboard.FocusedElement, this) ||
            menu.IsKeyboardFocusWithin)
            NetworkModeButton.Focus();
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
