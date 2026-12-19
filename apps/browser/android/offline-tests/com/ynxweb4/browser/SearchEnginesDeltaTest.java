package com.ynxweb4.browser;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.*;
public final class SearchEnginesDeltaTest {
  static int checks;
  static void check(boolean value,String label){checks++;if(!value)throw new AssertionError(label);}
  static class Prefs implements BrowserProfileStore.Preferences {
    final Map<String,Object> data=new LinkedHashMap<>(); boolean writable=true;
    public String getString(String key,String fallback){Object value=data.get(key);if(value==null)return fallback;if(!(value instanceof String))throw new ClassCastException();return (String)value;}
    public int getInt(String key,int fallback){Object value=data.get(key);if(value==null)return fallback;if(!(value instanceof Integer))throw new ClassCastException();return (Integer)value;}
    public boolean commit(Map<String,String> strings,Map<String,Integer> integers){if(!writable)return false;data.putAll(strings);data.putAll(integers);return true;}
  }
  static BrowserSearchEngines.Engine engine(BrowserSearchEngines catalog,String id){return catalog.available().stream().filter(e->e.id.equals(id)).findFirst().orElseThrow(()->new AssertionError(id));}
  static String queryValue(String url,String name)throws Exception{
    for(String field:URI.create(url).getRawQuery().split("&")){int at=field.indexOf('=');if(at>0&&field.substring(0,at).equals(name))return URLDecoder.decode(field.substring(at+1),"UTF-8");}
    throw new AssertionError(name);
  }
  public static void main(String[]args)throws Exception{
    Prefs prefs=new Prefs();prefs.data.put("unrelated","保留原偏好");
    BrowserProfileStore profile=new BrowserProfileStore(prefs);BrowserSearchEngines catalog=new BrowserSearchEngines(profile);
    check(catalog.available().size()==4,"four explicit providers");check(profile.searchTemplate().equals(BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE),"default unchanged");
    check(prefs.data.size()==1,"reading catalog never rewrites preferences");
    String text="中文 mixed & + / % # ? 🙂";
    Map<String,String> hosts=new LinkedHashMap<>();hosts.put("duckduckgo","duckduckgo.com");hosts.put("bing","www.bing.com");hosts.put("google","www.google.com");hosts.put("yandex","yandex.com");
    for(Map.Entry<String,String> item:hosts.entrySet()){
      BrowserSearchEngines.Engine e=engine(catalog,item.getKey());
      String url=BrowserNavigationPolicy.resolveInput(text,e.template);
      check(URI.create(url).getHost().equals(item.getValue()),"correct explicit provider");
      check(queryValue(url,item.getKey().equals("yandex")?"text":"q").equals(text),"Unicode/special query round trip");
      for(String denied:new String[]{"example.onion", "search example.onion", "https://EXAMPLE.ONION./", "example%2Eonion", "example。onion/path", "example%2Eonion%2Fprivate", "search example%E3%80%82onion%2Fprivate", "example%252Eonion%252Fprivate", "search example.ｏｎｉｏｎ/path"}){
        try{BrowserNavigationPolicy.resolveInput(denied,e.template);throw new AssertionError("onion escaped "+e.id);}catch(IllegalArgumentException expected){checks++;}
      }
    }
    check(catalog.setDefault(engine(catalog,"google")),"explicit default write");
    BrowserProfileStore restart=new BrowserProfileStore(prefs);check(restart.searchTemplate().equals(engine(catalog,"google").template),"cold read exact default");
    check("保留原偏好".equals(prefs.data.get("unrelated")),"unrelated data preserved");
    String oldDefault=profile.searchTemplate();
    check(profile.setCustomSearch("我的搜索🙂","https://example.org/find?fixed=%2F&q={query}"),"custom pair atomic save");
    check(profile.searchTemplate().equals(oldDefault),"custom edit never silently changes default");
    BrowserSearchEngines.Engine custom=engine(catalog,"custom");
    String customURL=BrowserNavigationPolicy.resolveInput(text,custom.template);
    check(customURL.contains("fixed=%2F"),"existing encoded bytes unchanged");check(queryValue(customURL,"q").equals(text),"custom query encoded once");
    check(catalog.setDefault(custom),"custom explicit default");
    check(new BrowserProfileStore(prefs).customSearchName().equals("我的搜索🙂"),"custom name persists");
    check(catalog.setDefault(engine(catalog,"bing")),"switch back default");check(!profile.customSearchTemplate().isEmpty(),"custom remains available after switch");
    Map<String,Object> snapshot=new LinkedHashMap<>(prefs.data);
    for(String invalid:new String[]{"http://example.org/?q={query}","https://example.onion/?q={query}","https://example.org/{query}","https://example.org/?q=x{query}","https://example.org/?q={query}&x={query}"})check(!profile.setCustomSearch("test",invalid),"invalid custom refused");
    check(snapshot.equals(prefs.data),"invalid edit preserves all original data");
    check(!profile.setCustomSearch("bad\u0000name",custom.template),"control name refused");
    prefs.writable=false;check(!catalog.setDefault(engine(catalog,"yandex")),"failed write is not success");check(snapshot.equals(prefs.data),"failed default preserves original");prefs.writable=true;
    Prefs oldPrefs=new Prefs();String legacy="https://legacy.example/search?term={query}";oldPrefs.data.put("search_template",legacy);
    BrowserSearchEngines oldCatalog=new BrowserSearchEngines(new BrowserProfileStore(oldPrefs));check(engine(oldCatalog,"saved").template.equals(legacy),"legacy custom retained");check(oldPrefs.data.size()==1,"legacy read never migrates or overwrites");
    BrowserSearchEngines.Selection a=new BrowserSearchEngines.Selection(),b=new BrowserSearchEngines.Selection();
    a.once(engine(catalog,"google"));b.once(engine(catalog,"yandex"));
    check(!a.resolve("https://example.org/page?q=%2F",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).search,"direct address is not search");check(a.isTemporary(),"direct address leaves temporary choice");
    try{a.resolve("example.onion",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE);throw new AssertionError("temporary onion");}catch(IllegalArgumentException expected){checks++;}
    check(a.isTemporary(),"blocked input leaves one-time choice");
    check(a.resolve(text,BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).url.startsWith("https://www.google.com/"),"tab A temporary provider");check(!a.isTemporary()&&b.isTemporary(),"only submitting tab consumes temporary");
    check(a.resolve("next query",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).url.startsWith("https://duckduckgo.com/"),"one-time returns to real default");
    check(b.resolve(text,BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).url.startsWith("https://yandex.com/"),"tab B independent provider");
    check(profile.searchTemplate().equals(snapshot.get("search_template")),"temporary never persists default");
    Prefs broken=new Prefs();broken.data.put("custom_search_template",Integer.valueOf(9));
    BrowserProfileStore brokenProfile=new BrowserProfileStore(broken);check(!brokenProfile.setCustomSearch("name",custom.template),"wrong type unknown preserved");check(broken.data.get("custom_search_template").equals(9),"unknown raw preserved");
    System.out.println("PASS search engines checks="+checks+"; production pure Java, no network/Android runtime");
  }
}
