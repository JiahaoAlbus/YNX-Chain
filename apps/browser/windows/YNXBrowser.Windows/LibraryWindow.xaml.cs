using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace YNXBrowser.Windows;

internal partial class LibraryWindow : Window
{
    const int PageSize = 30;
    static readonly Brush Ink = ColorBrush(0x14, 0x24, 0x43), Secondary = ColorBrush(0x50, 0x63, 0x7e),
        Divider = ColorBrush(0xe8, 0xed, 0xf6), Red = ColorBrush(0xa0, 0x24, 0x30),
        PaleRed = ColorBrush(0xff, 0xef, 0xf0);
    readonly Func<IReadOnlyList<LibraryEntry>> source;
    readonly Func<LibraryEntry, bool>? remove;
    readonly bool canOpen;
    LibraryEntry? confirming;
    int limit = PageSize;
    public LibraryEntry? Selected { get; private set; }

    public LibraryWindow(Window owner, string title, string boundary, Func<IReadOnlyList<LibraryEntry>> source,
                         bool canOpen, Func<LibraryEntry, bool>? remove)
    {
        this.source = source;
        this.canOpen = canOpen;
        this.remove = remove;
        InitializeComponent();
        Owner = owner;
        Title = Heading.Text = title;
        Boundary.Text = boundary;
        if (!canOpen) Hint.Text = "按文件名或来源网址筛选";
        Width = Math.Min(Width, SystemParameters.WorkArea.Width);
        Height = Math.Min(Height, SystemParameters.WorkArea.Height);
        Loaded += (_, _) => { Rebuild(); Filter.Focus(); };
    }

    static SolidColorBrush ColorBrush(byte r, byte g, byte b)
    {
        var brush = new SolidColorBrush(Color.FromRgb(r, g, b));
        brush.Freeze();
        return brush;
    }

    static TextBlock Label(string id, string text, bool heading)
    {
        var block = new TextBlock
        {
            Text = text, ToolTip = text, TextTrimming = TextTrimming.CharacterEllipsis,
            FontSize = heading ? 14 : 12, FontWeight = heading ? FontWeights.SemiBold : FontWeights.Normal,
            Foreground = heading ? Ink : Secondary, Margin = new Thickness(0, heading ? 0 : 4, 12, 0)
        };
        AutomationProperties.SetAutomationId(block, id);
        AutomationProperties.SetName(block, text);
        return block;
    }

    static Button ActionButton(string id, string caption, string explanation, Action action, bool danger = false)
    {
        var button = new Button { Content = caption, ToolTip = explanation, VerticalAlignment = VerticalAlignment.Center };
        if (danger) { button.Foreground = Red; button.Background = PaleRed; }
        AutomationProperties.SetAutomationId(button, id);
        AutomationProperties.SetName(button, explanation);
        button.Click += (_, _) => action();
        return button;
    }

    void FilterChanged(object sender, TextChangedEventArgs e)
    {
        if (!IsLoaded) return;
        limit = PageSize;
        confirming = null;
        Feedback.Text = "";
        Viewport.ScrollToTop();
        Rebuild();
    }

    void Rebuild()
    {
        Rows.Children.Clear();
        string key = Filter.Text.Trim();
        Hint.Visibility = Filter.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        var entries = source();
        var matches = entries.Where(row => row.Url.Contains(key, StringComparison.OrdinalIgnoreCase)
            || row.Title.Contains(key, StringComparison.OrdinalIgnoreCase)).ToList();
        CountLabel.Text = key.Length == 0 ? entries.Count + " 项" : matches.Count + " / " + entries.Count;
        Empty.Visibility = matches.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        Empty.Text = entries.Count == 0 ? "还没有" + Title : "没有匹配项，试试其他关键词";
        for (int i = 0; i < Math.Min(matches.Count, limit); i++) AddRow(matches[i], i);
        if (matches.Count > limit)
        {
            Rows.Children.Add(ActionButton("LibraryMore", "显示更多", "显示更多记录", () =>
            {
                limit += PageSize;
                Rebuild();
            }));
        }
    }

    void AddRow(LibraryEntry item, int index)
    {
        var row = new DockPanel { Margin = new Thickness(0, 11, 0, 11) };
        var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        DockPanel.SetDock(actions, Dock.Right);
        row.Children.Add(actions);
        var labels = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        labels.Children.Add(Label("LibraryTitle" + index, string.IsNullOrWhiteSpace(item.Title) ? item.Url : item.Title, true));
        labels.Children.Add(Label("LibraryUrl" + index, item.Url, false));
        row.Children.Add(labels);
        Rows.Children.Add(new Border { BorderBrush = Divider, BorderThickness = new Thickness(0, 0, 0, 1), Child = row });

        if (confirming == item && remove != null)
        {
            var cancel = ActionButton("LibraryCancel" + index, "取消", "保留书签", CancelRemoval);
            actions.Children.Add(cancel);
            actions.Children.Add(ActionButton("LibraryConfirm" + index, "确认移除", "确认移除这条书签", () =>
            {
                if (confirming != item) return;
                bool removed = remove(item);
                Feedback.Text = removed ? "已移除这条书签。" : "无法移除，书签可能已更改。请关闭后重新打开。";
                confirming = null;
                Rebuild();
                Filter.Focus();
            }, true));
            cancel.Focus();
            return;
        }
        if (canOpen)
            actions.Children.Add(ActionButton("LibraryOpen" + index, "打开", "在新普通标签页打开 " + item.Url, () =>
            {
                Selected = item;
                DialogResult = true;
            }));
        if (remove != null)
            actions.Children.Add(ActionButton("LibraryRemove" + index, "移除", "移除书签 " + item.Url, () =>
            {
                confirming = item;
                Feedback.Text = "仅移除这条书签，历史记录不变。";
                Rebuild();
            }));
    }

    void CancelRemoval()
    {
        confirming = null;
        Feedback.Text = "";
        Rebuild();
        Filter.Focus();
    }

    void WindowKey(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape && confirming != null)
        {
            e.Handled = true;
            CancelRemoval();
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.F)
        {
            e.Handled = true;
            Filter.Focus();
            Filter.SelectAll();
        }
    }

    void CloseWindow(object sender, RoutedEventArgs e) => Close();
}
