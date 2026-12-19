package com.ynxweb4.browser;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Ordinary profile only. Uses the existing v2 keys, never WebView/private storage. */
public final class BrowserProfileStore {
  public static final String PREFS="browser_state_v2";
  public static final String SEARCH_TEMPLATE_KEY="search_template";
  private static final int MAX_TABS=100,MAX_PAGES=500;
  /** Consumer serializes all store calls and preference edits on its main thread.
   * commit must atomically persist ALL entries and return the real synchronous commit result.
   * Missing values must return fallback; a type mismatch must throw rather than erase data. */
  public interface Preferences {
    String getString(String key,String fallback);
    int getInt(String key,int fallback);
    boolean commit(Map<String,String> strings,Map<String,Integer> ints);
  }
  public static final class TabRecord {
    public final String id,url,title;public final boolean privacy;
    public TabRecord(String id,String url,String title,boolean privacy){this.id=id;this.url=url;this.title=title;this.privacy=privacy;}
  }
  public static final class PageRecord {
    public final String url,title;public final long at;
    public PageRecord(String url,String title,long at){this.url=url;this.title=title;this.at=at;}
  }
  public static final class Session {
    public final List<TabRecord> tabs;public final int activeIndex;public final List<String> issues;
    private Session(List<TabRecord> tabs,int active,List<String>issues){this.tabs=Collections.unmodifiableList(tabs);this.activeIndex=active;this.issues=Collections.unmodifiableList(issues);}
  }
  private final Preferences preferences;
  public BrowserProfileStore(Preferences preferences){if(preferences==null)throw new IllegalArgumentException("Missing preferences");this.preferences=preferences;}

  public synchronized Session loadSession(){
    List<TabRecord>tabs=new ArrayList<>();List<String>issues=new ArrayList<>();Set<String>ids=new HashSet<>();int selected=0,active=-1;
    try{selected=preferences.getInt("active",0);}catch(RuntimeException e){issues.add("active:invalid-type");}
    String raw;try{raw=preferences.getString("tabs","[]");}catch(RuntimeException e){issues.add("tabs:invalid-type-preserved");return new Session(tabs,0,issues);}
    List<?>rows=array(raw,issues,"tabs");for(int i=0;i<rows.size();i++){
      try{TabRecord tab=tab(rows.get(i));unknown(object(rows.get(i)),issues,"tabs","id","url","title","privacy","private","mode");if(!ids.add(tab.id))throw new IllegalArgumentException("duplicate-id");if(tabs.size()>=MAX_TABS)throw new IllegalArgumentException("tab-limit");if(i==selected)active=tabs.size();tabs.add(tab);}
      catch(IllegalArgumentException e){issues.add("tabs:"+i+":rejected");}
    }
    if(active<0){active=0;if(!tabs.isEmpty()&&selected!=0)issues.add("active:unavailable");}
    return new Session(tabs,active,issues);
  }

  public synchronized boolean saveSession(List<TabRecord> tabs,int activeIndex){
    if(tabs==null||tabs.size()>MAX_TABS||activeIndex<0||(!tabs.isEmpty()&&activeIndex>=tabs.size())||(tabs.isEmpty()&&activeIndex!=0))return false;
    List<Object>rows=new ArrayList<>();Set<String>ids=new HashSet<>();try{
      for(TabRecord t:tabs){if(t==null||t.privacy||!validId(t.id)||!ids.add(t.id))return false;rows.add(tabMap(new TabRecord(t.id,BrowserNavigationPolicy.requireWebUrl(t.url),title(t.title,t.url),false)));}
      int oldActive=preferences.getInt("active",0);Session prior=loadSession();String raw=preferences.getString("tabs","[]");Map<String,String>writes=new LinkedHashMap<>();
      if(!prior.issues.isEmpty()&&(!backup("tabs",raw,writes)||!backup("active",Integer.toString(oldActive),writes)))return false;
      writes.put("tabs",BrowserStateJson.stringify(rows));return preferences.commit(writes,Collections.singletonMap("active",activeIndex));
    }catch(RuntimeException e){return false;}
  }

  public synchronized String searchTemplate(){
    try{return BrowserNavigationPolicy.requireSearchTemplate(preferences.getString(SEARCH_TEMPLATE_KEY,BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE));}
    catch(RuntimeException e){return BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE;}
  }
  /** Called only by an explicit engine choice. Loading never overwrites an invalid saved choice. */
  public synchronized boolean setSearchTemplate(String template){
    try{String valid=BrowserNavigationPolicy.requireSearchTemplate(template),raw=preferences.getString(SEARCH_TEMPLATE_KEY,null);Map<String,String>writes=new LinkedHashMap<>();
      if(raw!=null){try{BrowserNavigationPolicy.requireSearchTemplate(raw);}catch(IllegalArgumentException e){if(!backup(SEARCH_TEMPLATE_KEY,raw,writes))return false;}}
      writes.put(SEARCH_TEMPLATE_KEY,valid);return preferences.commit(writes,Collections.emptyMap());
    }catch(RuntimeException e){return false;}
  }

  public static String requireSearchName(String input) {
    if (input == null) throw new IllegalArgumentException("Missing search name");
    String name = input.trim();
    if (name.isEmpty() || name.codePointCount(0, name.length()) > 80)
      throw new IllegalArgumentException("Search name must contain 1–80 characters");
    for (int i = 0; i < name.length(); i++) {
      char c = name.charAt(i);
      if (Character.isISOControl(c)) throw new IllegalArgumentException("Control character in search name");
      if (Character.isHighSurrogate(c)) {
        if (++i >= name.length() || !Character.isLowSurrogate(name.charAt(i))) throw new IllegalArgumentException("Invalid Unicode name");
      } else if (Character.isLowSurrogate(c)) throw new IllegalArgumentException("Invalid Unicode name");
    }
    return name;
  }

  public synchronized String customSearchTemplate() {
    try {
      String raw = preferences.getString("custom_search_template", "");
      return raw.isEmpty() ? "" : BrowserNavigationPolicy.requireSearchTemplate(raw);
    } catch (RuntimeException error) { return ""; }
  }

  public synchronized String customSearchName() {
    try { return requireSearchName(preferences.getString("custom_search_name", "自定义")); }
    catch (RuntimeException error) { return "自定义"; }
  }

  /** Explicit custom edit; does not silently change the existing default engine. */
  public synchronized boolean setCustomSearch(String name, String template) {
    try {
      name = requireSearchName(name);
      template = BrowserNavigationPolicy.requireSearchTemplate(template);
      String oldName = preferences.getString("custom_search_name", null);
      String oldTemplate = preferences.getString("custom_search_template", null);
      Map<String,String> writes = new LinkedHashMap<>();
      if (oldName != null) {
        try { requireSearchName(oldName); }
        catch (IllegalArgumentException error) { if (!backup("custom_search_name", oldName, writes)) return false; }
      }
      if (oldTemplate != null) {
        try { BrowserNavigationPolicy.requireSearchTemplate(oldTemplate); }
        catch (IllegalArgumentException error) { if (!backup("custom_search_template", oldTemplate, writes)) return false; }
      }
      writes.put("custom_search_name", name);
      writes.put("custom_search_template", template);
      return preferences.commit(writes, Collections.emptyMap());
    } catch (RuntimeException error) { return false; }
  }

  public synchronized List<PageRecord> history(){try{return Collections.unmodifiableList(pages("history",new ArrayList<>()));}catch(RuntimeException e){return Collections.emptyList();}}
  public synchronized List<PageRecord> bookmarks(){try{return Collections.unmodifiableList(pages("bookmarks",new ArrayList<>()));}catch(RuntimeException e){return Collections.emptyList();}}
  public synchronized boolean recordVisit(String url,String title,long at){return putPage("history",url,title,at,false);}
  public synchronized boolean putBookmark(String url,String title,long at){return putPage("bookmarks",url,title,at,true);}
  public synchronized boolean updateHistoryTitle(String url,String title){
    try{String canonical=BrowserNavigationPolicy.canonicalUrl(url);List<String>issues=new ArrayList<>();List<PageRecord>rows=pages("history",issues);boolean found=false;
      for(int i=0;i<rows.size();i++){PageRecord r=rows.get(i);if(r.url.equals(canonical)){rows.set(i,new PageRecord(r.url,title(title,url),r.at));found=true;break;}}
      return found&&writePages("history",rows,issues);
    }catch(RuntimeException e){return false;}
  }
  public synchronized boolean removeBookmark(String url){
    try{String canonical=BrowserNavigationPolicy.canonicalUrl(url);List<String>issues=new ArrayList<>();List<PageRecord>rows=pages("bookmarks",issues);boolean removed=rows.removeIf(r->r.url.equals(canonical));return removed&&writePages("bookmarks",rows,issues);}catch(RuntimeException e){return false;}
  }
  public synchronized boolean clearHistory(){return clearPages("history");}
  public synchronized boolean clearBookmarks(){return clearPages("bookmarks");}
  public synchronized boolean clearSession(){
    try{String raw=preferences.getString("tabs","[]");int oldActive=preferences.getInt("active",0);Map<String,String>writes=new LinkedHashMap<>();if(!backup("tabs",raw,writes)||!backup("active",Integer.toString(oldActive),writes))return false;writes.put("tabs","[]");return preferences.commit(writes,Collections.singletonMap("active",0));}catch(RuntimeException e){return false;}
  }

  private boolean clearPages(String key){try{String raw=preferences.getString(key,"[]");Map<String,String>writes=new LinkedHashMap<>();if(!backup(key,raw,writes))return false;writes.put(key,"[]");return preferences.commit(writes,Collections.emptyMap());}catch(RuntimeException e){return false;}}
  private boolean putPage(String key,String url,String name,long at,boolean bookmark){
    if(at<0)return false;try{String canonical=BrowserNavigationPolicy.canonicalUrl(url);List<String>issues=new ArrayList<>();List<PageRecord>rows=pages(key,issues);long time=at;
      if(bookmark)for(PageRecord row:rows)if(row.url.equals(canonical)){time=row.at;break;}
      rows.removeIf(r->r.url.equals(canonical));rows.add(0,new PageRecord(canonical,title(name,url),time));while(rows.size()>MAX_PAGES)rows.remove(rows.size()-1);return writePages(key,rows,issues);
    }catch(RuntimeException e){return false;}
  }
  private boolean writePages(String key,List<PageRecord>rows,List<String>issues){
    Map<String,String>writes=new LinkedHashMap<>();String raw=preferences.getString(key,"[]");if(!issues.isEmpty()&&!backup(key,raw,writes))return false;List<Object>encoded=new ArrayList<>();
    for(PageRecord r:rows){Map<String,Object>m=new LinkedHashMap<>();m.put("url",r.url);m.put("title",r.title);m.put("at",r.at);encoded.add(m);}writes.put(key,BrowserStateJson.stringify(encoded));return preferences.commit(writes,Collections.emptyMap());
  }
  private List<PageRecord> pages(String key,List<String>issues){
    List<PageRecord>out=new ArrayList<>();Set<String>seen=new HashSet<>();String raw=preferences.getString(key,"[]");List<?>rows=array(raw,issues,key);
    for(int i=0;i<rows.size();i++)try{Map<?,?>m=object(rows.get(i));ordinary(m);String url=BrowserNavigationPolicy.canonicalUrl(string(m,"url"));Object at=m.get("at");if(!(at instanceof Long)||((Long)at)<0)throw new IllegalArgumentException("timestamp");if(!seen.add(url))throw new IllegalArgumentException("duplicate-url");if(out.size()>=MAX_PAGES)throw new IllegalArgumentException("limit");unknown(m,issues,key,"url","title","at","privacy","private","mode");out.add(new PageRecord(url,title(optionalTitle(m),url),(Long)at));}catch(IllegalArgumentException e){issues.add(key+":"+i+":rejected");}
    return out;
  }
  private static List<?> array(String raw,List<String>issues,String key){try{Object v=BrowserStateJson.parse(raw);if(!(v instanceof List))throw new IllegalArgumentException();return(List<?>)v;}catch(IllegalArgumentException e){issues.add(key+":invalid-json-preserved");return Collections.emptyList();}}
  private static TabRecord tab(Object value){Map<?,?>m=object(value);ordinary(m);String id=string(m,"id"),url=BrowserNavigationPolicy.requireWebUrl(string(m,"url"));if(!validId(id))throw new IllegalArgumentException("id");return new TabRecord(id,url,title(optionalTitle(m),url),false);}
  private static boolean validId(String id){return id!=null&&id.matches("[A-Za-z0-9._:-]{1,128}");}
  private static Map<?,?> object(Object value){if(!(value instanceof Map))throw new IllegalArgumentException("record");return(Map<?,?>)value;}
  private static String string(Map<?,?>m,String key){Object v=m.get(key);if(!(v instanceof String))throw new IllegalArgumentException("field "+key);return(String)v;}
  private static String optionalTitle(Map<?,?>m){Object t=m.get("title");if(t==null)return null;if(!(t instanceof String))throw new IllegalArgumentException("title");return(String)t;}
  private static void ordinary(Map<?,?>m){for(String key:new String[]{"privacy","private"})if(m.containsKey(key)&&!Boolean.FALSE.equals(m.get(key)))throw new IllegalArgumentException("private record");if(m.containsKey("mode")&&!"standard".equals(m.get("mode")))throw new IllegalArgumentException("foreign mode");}
  private static String title(String value,String url){if(value==null||value.trim().isEmpty())return java.net.URI.create(BrowserNavigationPolicy.requireWebUrl(url)).getHost();StringBuilder clean=new StringBuilder();for(int i=0;i<value.length();){int cp=value.codePointAt(i);int width=Character.charCount(cp);if(clean.length()+width>512)break;i+=width;if(cp>=0xD800&&cp<=0xDFFF)clean.append('\uFFFD');else if(Character.isISOControl(cp))clean.append(' ');else clean.appendCodePoint(cp);}return clean.toString();}
  private static Map<String,Object>tabMap(TabRecord t){Map<String,Object>m=new LinkedHashMap<>();m.put("id",t.id);m.put("url",t.url);m.put("title",t.title);return m;}
  private static void unknown(Map<?,?>m,List<String>issues,String key,String...known){Set<String>keys=new HashSet<>();Collections.addAll(keys,known);for(Object k:m.keySet())if(!keys.contains(k)){issues.add(key+":unknown-field-preserved");break;}}
  /** Backup and replacement share one commit, so commit failure cannot destroy original data. */
  private boolean backup(String key,String raw,Map<String,String>writes){
    if(raw==null||raw.equals("[]"))return true;try{byte[]digest=MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8));StringBuilder hex=new StringBuilder();for(byte b:digest)hex.append(String.format(java.util.Locale.ROOT,"%02x",b&255));String backup="recovery:"+key+":"+hex;String old=preferences.getString(backup,null);if(old!=null&&!old.equals(raw))return false;if(old==null)writes.put(backup,raw);return true;}catch(java.security.NoSuchAlgorithmException e){throw new IllegalStateException(e);}
  }
}
