using Microsoft.Win32;
using System;
using System.IO;
using System.Windows;

namespace YNXBrowser.Windows;

internal partial class DownloadReviewWindow : Window
{
    readonly string proposed;
    string selected;

    DownloadReviewWindow(Window owner, string from, string suggested, bool isPrivate)
    {
        InitializeComponent();
        Owner = owner;
        proposed = selected = suggested;
        Origin.Text = string.IsNullOrWhiteSpace(from) ? "当前页面提供的文件" : from;
        if (isPrivate) PrivateTip.Visibility = Visibility.Visible;
        Refresh();
        Loaded += (_, _) => Cancel.Focus();
    }

    internal static string? Review(Window owner, string from, string suggested, bool isPrivate)
    {
        var prompt = new DownloadReviewWindow(owner, from, suggested, isPrivate);
        return prompt.ShowDialog() == true ? prompt.selected : null;
    }

    void Refresh()
    {
        FileLabel.Text = Path.GetFileName(selected);
        Destination.Text = selected;
        Accept.IsEnabled = DownloadTarget.Fresh(proposed, selected);
        Problem.Visibility = Accept.IsEnabled ? Visibility.Collapsed : Visibility.Visible;
        if (!Accept.IsEnabled)
            Problem.Text = "文件名已占用或路径不可用。请点“另存为”，选择本机新文件并保留原扩展名。";
    }

    void ChooseLocation(object sender, RoutedEventArgs args)
    {
        var directory = Path.GetDirectoryName(selected);
        var dialog = new SaveFileDialog
        {
            Title = "选择下载位置",
            CheckPathExists = true,
            CreatePrompt = false,
            // The native picker never writes a file. An existing entry will
            // be declined in Refresh instead of asking to overwrite it.
            OverwritePrompt = false,
            AddExtension = false,
            AddToRecent = false,
            FileName = Path.GetFileName(selected),
            RestoreDirectory = true,
            ValidateNames = true
        };
        if (directory != null && DownloadTarget.Fresh(proposed, selected))
            dialog.InitialDirectory = directory;
        try
        {
            if (dialog.ShowDialog(this) != true || !IsVisible) return;
            selected = dialog.FileName;
            Refresh();
            if (Accept.IsEnabled) Accept.Focus();
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException
            or InvalidOperationException or NotSupportedException or System.Runtime.InteropServices.COMException)
        {
            if (!IsVisible) return;
            Accept.IsEnabled = false;
            Problem.Text = "无法选择这个位置，请换一个本机文件夹。";
            Problem.Visibility = Visibility.Visible;
        }
    }

    void AcceptLocation(object sender, RoutedEventArgs args)
    {
        Refresh();
        if (Accept.IsEnabled) DialogResult = true;
    }
}
