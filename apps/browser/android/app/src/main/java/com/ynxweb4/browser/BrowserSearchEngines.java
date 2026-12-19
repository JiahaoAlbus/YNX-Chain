package com.ynxweb4.browser;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Explicit provider selection only. No requests, suggestions, fallback or private storage. */
public final class BrowserSearchEngines {
  public static final class Engine {
    public final String id, name, template;
    private Engine(String id, String name, String template) {
      this.id = id; this.name = name;
      this.template = BrowserNavigationPolicy.requireSearchTemplate(template);
    }
  }
  private static final List<Engine> BUILT_INS;
  static {
    List<Engine> engines = new ArrayList<>();
    engines.add(new Engine("duckduckgo", "DuckDuckGo", BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE));
    engines.add(new Engine("bing", "Bing", "https://www.bing.com/search?q={query}"));
    engines.add(new Engine("google", "Google", "https://www.google.com/search?q={query}"));
    engines.add(new Engine("yandex", "Yandex", "https://yandex.com/search/?text={query}"));
    BUILT_INS = Collections.unmodifiableList(engines);
  }
  private final BrowserProfileStore profile;
  public BrowserSearchEngines(BrowserProfileStore profile) { this.profile = profile; }
  public List<Engine> available() {
    List<Engine> engines = new ArrayList<>(BUILT_INS);
    String custom = profile.customSearchTemplate();
    if (!custom.isEmpty()) engines.add(new Engine("custom", profile.customSearchName(), custom));
    String saved = profile.searchTemplate();
    boolean represented = false;
    for (Engine engine : engines) represented |= engine.template.equals(saved);
    if (!represented) engines.add(new Engine("saved", "原有自定义", saved));
    return Collections.unmodifiableList(engines);
  }
  public String nameForTemplate(String template) {
    for (Engine engine : available()) if (engine.template.equals(template)) return engine.name;
    return "自定义";
  }
  public boolean setDefault(Engine engine) { return profile.setSearchTemplate(engine.template); }

  /** One next search in this tab; direct addresses and rejected input do not consume it. */
  public static final class Selection {
    private String temporary;
    public void once(Engine engine) { temporary = engine.template; }
    public boolean isTemporary() { return temporary != null; }
    public void clear() { temporary = null; }
    public String effective(String defaultTemplate) { return temporary == null ? defaultTemplate : temporary; }
    public BrowserNavigationPolicy.Target resolve(String input, String defaultTemplate) {
      BrowserNavigationPolicy.Target target = BrowserNavigationPolicy.resolveTarget(input, effective(defaultTemplate));
      if (target.search) temporary = null;
      return target;
    }
  }
}
