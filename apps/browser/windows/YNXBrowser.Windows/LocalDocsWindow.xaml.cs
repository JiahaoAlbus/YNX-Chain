using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace YNXBrowser.Windows;

internal partial class LocalDocsWindow : Window
{
    internal string? SelectedUrl { get; private set; }
    LocalDocPage? displayed;
    Button? first;
    static readonly SolidColorBrush Ink = new(Color.FromRgb(0x14, 0x24, 0x43));
    static readonly SolidColorBrush Link = new(Color.FromRgb(0x00, 0x2F, 0xA7));
    static readonly SolidColorBrush Rule = new(Color.FromRgb(0xE4, 0xE9, 0xF1));

    internal LocalDocsWindow(Window owner, string query, bool privacy)
    {
        InitializeComponent();
        Owner = owner;
        Boundary.Text = privacy
            ? "查询留在本机。打开链接会在原无痕标签使用普通网络。"
            : "查询留在本机。只有打开链接时才从原标签访问网站。";
        Query.Text = query;
        Render();
        Loaded += (_, _) =>
        {
            if (IsActive && Query.Focus()) Query.SelectAll();
        };
        Closed += (_, _) => { displayed = null; first = null; Rows.Children.Clear(); Query.Clear(); };
    }

    void Search(object sender, RoutedEventArgs e) => Render();

    void QueryKey(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            if (!e.IsRepeat) Render();
        }
        else if (e.Key == Key.Down && first != null)
        {
            e.Handled = true;
            first.Focus();
        }
    }

    void DialogKey(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.L || Keyboard.Modifiers != ModifierKeys.Control) return;
        e.Handled = true;
        Query.Focus();
        Query.SelectAll();
    }

    void OnEdit(object sender, TextChangedEventArgs e)
    {
        if (Rows == null || Summary == null || Coverage == null) return;
        displayed = null;
        first = null;
        Rows.Children.Clear();
        Summary.Text = "按 Enter 搜索本地文档";
        Coverage.Text = "";
    }

    void Render()
    {
        first = null;
        Rows.Children.Clear();
        Pane.ScrollToTop();
        var page = displayed = LocalDocSearch.Query(Query.Text);
        Coverage.Text = page.Count > 0 && page.UpdatedAt is { } stamp
            ? $"Python 标准库 · {page.Count} 篇 · 索引更新于 {stamp:yyyy-MM-dd}" +
                (page.IsStale ? " · 内容可能已更新" : "") : "";
        if (page.State != LocalDocState.Ok)
        {
            Summary.Text = page.State == LocalDocState.Invalid
                ? $"请输入 1 至 {LocalDocSearch.MaxQueryLength} 个字符的关键词"
                : "本地文档索引不可用";
            Explain(page.State == LocalDocState.Invalid
                ? "试试“时区”或 sqlite3。查询不会转交互联网搜索引擎。"
                : "请检查软件更新，或关闭此窗口后自行选择其他引擎。没有发送查询。");
            return;
        }
        Summary.Text = page.Results.Count == 0 ? "本地文档 · 没有匹配结果" : $"本地文档 · 找到 {page.Results.Count} 条";
        if (page.Results.Count == 0)
        {
            Explain("这里只查找随软件提供的 Python 文档标题。可以更换关键词，或关闭窗口后按 Ctrl+K 另选引擎。");
            return;
        }
        for (int i = 0; i < page.Results.Count; i++)
        {
            var hit = page.Results[i];
            var row = new DockPanel { LastChildFill = true };
            var open = new Button { Content = "打开", VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(12,0,4,0) };
            AutomationProperties.SetAutomationId(open, "YnxDocsOpen" + i);
            AutomationProperties.SetName(open, $"打开第 {i+1} 条结果");
            DockPanel.SetDock(open, Dock.Right);
            row.Children.Add(open);
            first ??= open;
            var words = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var title = new TextBlock { Text = hit.Title, TextWrapping = TextWrapping.Wrap, FontWeight = FontWeights.SemiBold, Foreground = Ink };
            var address = new TextBlock { Text = hit.Url, TextWrapping = TextWrapping.Wrap, FontSize = 12, Foreground = Link, Margin = new Thickness(0,4,0,0) };
            AutomationProperties.SetAutomationId(title, "YnxDocsTitle" + i);
            AutomationProperties.SetAutomationId(address, "YnxDocsUrl" + i);
            words.Children.Add(title);
            words.Children.Add(address);
            row.Children.Add(words);
            Rows.Children.Add(new Border { Child = row, Padding = new Thickness(0,12,0,12),
                BorderBrush = Rule, BorderThickness = new Thickness(0,1,0,0) });
            void Choose()
            {
                if (!IsVisible || !ReferenceEquals(page, displayed) || !LocalDocSearch.IsCatalogUrl(hit.Url)) return;
                SelectedUrl = hit.Url;
                DialogResult = true;
            }
            open.Click += (_, _) => Choose();
            words.Cursor = Cursors.Hand;
            words.MouseLeftButtonUp += (_, e) => { e.Handled = true; Choose(); };
        }
    }

    void Explain(string message) => Rows.Children.Add(new TextBlock { Text = message,
        Foreground = Ink, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0,12,12,0) });
}
