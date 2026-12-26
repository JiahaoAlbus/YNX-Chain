# Windows QA 13 packaging

Use the exact unsigned QA publication of YNXBrowser.Windows, the matching Windows architecture and the verified NuGet packages used by that build. Create a fresh output directory outside the source tree. The following example runs from this installer source directory. The paths represent isolated, preselected inputs. Replace win-arm64 with win-x64 for the other edition.

```sh
python package.py prepare --rid win-arm64 --published <browser-publish> --packages <verified-nupkg-folder> --output <new-staging>
dotnet publish <new-staging>/src/Install.csproj -c Release -p:EnableWindowsTargeting=true -p:RuntimeIdentifier=win-arm64 -p:SelfContained=true -p:DebugType=None -p:DebugSymbols=false -o <new-staging>/publish
python package.py finish --rid win-arm64 --published <new-staging>/publish --output <new-staging>
python test-payload.py --output <fresh-test-directory>
```

The packaging step checks the Windows executable, .NET and WebView2 dependency versions, and the architecture of the native loader and runtime. It copies the corresponding notices from the Microsoft packages. The browser and installer share the same runtime. The installer's reviewed payload list is embedded at build time. The packaging step checks the list against every packaged file and reads back the ZIP entries.

Run Install-YNXBrowserQA.exe only after verifying the complete archive against the independently supplied SHA-256 and reviewing the source. This is unsigned QA software. File hashes inside the package do not establish publisher identity. The [Windows Shell Link API](https://learn.microsoft.com/windows/win32/shell/links) creates a user shortcut after the checked files are installed. Existing folders and shortcuts are preserved. A failed copy leaves only an incomplete staging directory. A failed shortcut operation preserves the installed files and reports that partial outcome. There is no self-update, protocol activation, key provisioning, elevation or automatic launch.

The file-copy test uses .NET 8 and isolated temporary files. Actual user consent, Windows policy, shortcut creation, runtime availability and first launch still require an authorized Windows machine. Never change local security controls in response to a blocked launch.
