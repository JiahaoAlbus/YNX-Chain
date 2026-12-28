using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace YNXBrowser.Windows;

public partial class MainWindow
{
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
