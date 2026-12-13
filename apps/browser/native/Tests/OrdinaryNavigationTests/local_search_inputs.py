"""Stage the native search panel used by extracted navigation methods."""
import hashlib
import json
from pathlib import Path


def include_local_search(argv, work):
    """Compile the real panel in this probe's module, without a Browser launch."""
    native = Path(__file__).resolve().parents[2] / 'Sources/YNXBrowserNative'
    main = (work / 'controller.swift').read_text()
    start = main.index('final class LibraryDocumentView:')
    end = main.index('\n}', start) + 2
    view = work / 'LibraryDocumentView.swift'
    view.write_text('import AppKit\n' + main[start:end] + '\n')
    files = [str(view)]
    pins = {}
    for name in ['BrowserChromeComponents.swift', 'BrowserEmbeddedSearch.swift',
                 'BrowserLocalSearchData.swift', 'BrowserLocalSearchPanel.swift']:
        source = native / name
        destination = work / name
        # Some probes already compile the chrome components from their snapshot.
        if str(destination) not in argv:
            destination.write_bytes(source.read_bytes())
            files.append(str(destination))
        pins[str(source)] = hashlib.sha256(destination.read_bytes()).hexdigest()
    argv[argv.index('-o'):argv.index('-o')] = files
    (work / 'local-search-inputs.json').write_text(json.dumps(pins, indent=2) + '\n')
    return pins


def local_search_changed(pins):
    return any(hashlib.sha256(Path(name).read_bytes()).hexdigest() != digest
               for name, digest in pins.items())
