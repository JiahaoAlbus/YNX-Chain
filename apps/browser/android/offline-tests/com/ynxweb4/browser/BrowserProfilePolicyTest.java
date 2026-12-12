package com.ynxweb4.browser;

import java.util.*;

public final class BrowserProfilePolicyTest {
  private static int checks;
  private static void check(boolean ok,String name){checks++;if(!ok)throw new AssertionError(name);}
  private static void rejects(Runnable body,String name){try{body.run();throw new AssertionError("accepted "+name);}catch(IllegalArgumentException expected){checks++;}}
  private static final class Memory implements BrowserProfileStore.Preferences {
    final Map<String,Object> data=new LinkedHashMap<>();int commits;boolean fail;
    public String getString(String key,String fallback){Object v=data.get(key);return v==null?fallback:(String)v;}
    public int getInt(String key,int fallback){Object v=data.get(key);return v==null?fallback:(Integer)v;}
    public boolean commit(Map<String,String>strings,Map<String,Integer>ints){commits++;if(fail)return false;data.putAll(strings);data.putAll(ints);return true;}
    boolean backed(String key,String raw){for(Map.Entry<String,Object>e:data.entrySet())if(e.getKey().startsWith("recovery:"+key+":")&&raw.equals(e.getValue()))return true;return false;}
  }
  private static String tab(String id,String url){return "{\"id\":\""+id+"\",\"url\":\""+url+"\",\"title\":\"Saved\"}";}
  private static BrowserProfileStore.TabRecord row(String id,String url){return new BrowserProfileStore.TabRecord(id,url,"Title",false);}
  public static void main(String[]args){navigation();session();library();corruption();System.out.println("PASS Android Standard navigation/profile checks="+checks+"; pure Java, no android.jar/network/profile effects");}
  private static void navigation(){
    check(BrowserNavigationPolicy.resolveInput("中文 隐私 + & /",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).equals("https://duckduckgo.com/?q=%E4%B8%AD%E6%96%87%20%E9%9A%90%E7%A7%81%20%2B%20%26%20%2F"),"UTF8 search as one value");
    check(BrowserNavigationPolicy.resolveInput("example.com/a?x=1",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).equals("https://example.com/a?x=1"),"bare domain");
    check(BrowserNavigationPolicy.resolveInput("EXAMPLE.com:8443/a",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).equals("https://example.com:8443/a"),"host port");
    check(BrowserNavigationPolicy.requireWebUrl("https://例子.测试/路径?q=中文").startsWith("https://xn--fsqu00a.xn--0zwm56d/"),"IDN+UTF8 path");
    check(BrowserNavigationPolicy.canonicalUrl("HTTPS://EXAMPLE.COM:443/a/../b#first").equals("https://example.com/b"),"canonical identity");
    check(BrowserNavigationPolicy.requireWebUrl("http://127.0.0.1:8080/").equals("http://127.0.0.1:8080/"),"explicit Standard HTTP allowed");
    check(BrowserNavigationPolicy.requireWebUrl("https://[::1]:443/").equals("https://[::1]/"),"IPv6");
    for(String url:new String[]{"javascript:alert(1)","file:///etc/passwd","content://provider/a","data:text/html,hi","intent://x","https://name:pass@example.com/","https://x.com\\@evil.com/","https://x.com/%0aHeader:x","https://x.com:0/","https://x.com:99999/","https://x.com:/","https://x.com/%ZZ","https://x.com/\n","https://x.com/\ud800","https://x.com\u00a0.evil/","//example.com/"})rejects(()->BrowserNavigationPolicy.requireWebUrl(url),"unsafe URL "+url);
    for(String value:new String[]{"javascript:alert(1)","data:text/plain,hi","file:///tmp/x","intent://x","https://bad host/x"})rejects(()->BrowserNavigationPolicy.resolveInput(value,BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE),"scheme/authority injection");
    String custom="https://find.example/search?lang=zh&q={query}";
    check(BrowserNavigationPolicy.requireSearchTemplate(custom).equals(custom),"custom exact");
    check(BrowserNavigationPolicy.resolveInput("a&b=c #",custom).equals("https://find.example/search?lang=zh&q=a%26b%3Dc%20%23"),"template query injection prevented");
    for(String value:new String[]{"http://find.example/?q={query}","https://{query}.example/?q=x","https://find.example/{query}","https://find.example/?q=x{query}","https://find.example/?{query}=x","https://find.example/?q={query}&x={query}","https://find.example/?q={query}#x","https://u:p@find.example/?q={query}","https://find.example/?q=static"})rejects(()->BrowserNavigationPolicy.requireSearchTemplate(value),"invalid template");
  }
  private static void session(){
    Memory m=new Memory();String raw="["+tab("a","https://example.com/one")+",{\"id\":\"private\",\"url\":\"https://secret.example/\",\"privacy\":true},"+tab("a","https://duplicate.example/")+","+tab("b","https://example.com/two")+","+tab("c","javascript:bad")+"]";m.data.put("tabs",raw);m.data.put("active",3);BrowserProfileStore s=new BrowserProfileStore(m);BrowserProfileStore.Session saved=s.loadSession();
    check(saved.tabs.size()==2&&saved.activeIndex==1&&saved.tabs.get(1).id.equals("b"),"active ordinal remapped after rejected records");check(saved.issues.size()==3,"three rejected records");check(m.commits==0&&m.data.get("tabs").equals(raw),"load never resets data");
    check(s.saveSession(saved.tabs,1),"save sanitized session");check(m.backed("tabs",raw),"exact original session backed atomically");check(new BrowserProfileStore(m).loadSession().tabs.get(1).title.equals("Saved"),"cold restore title/id");check(new BrowserProfileStore(m).loadSession().activeIndex==1,"cold restore active");
    String before=(String)m.data.get("tabs");check(!s.saveSession(Arrays.asList(row("x","https://example.com/"),row("x","https://other.example/")),0),"save duplicate id refused");check(m.data.get("tabs").equals(before),"rejected session no change");check(!s.saveSession(Arrays.asList(new BrowserProfileStore.TabRecord("p","https://secret.example/","Private",true)),0),"private never saved");
    check(s.saveSession(Arrays.asList(row("x","https://example.com/"),row("y","https://example.com/")),1),"two normal tabs same URL legal");check(s.loadSession().tabs.size()==2,"sameURL tabs not collapsed");check(!s.saveSession(s.loadSession().tabs,2),"bad active index rejects");check(s.clearSession()&&s.loadSession().tabs.isEmpty(),"explicit clear session");
    check(s.searchTemplate().equals(BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE),"DDG default");String custom="https://find.example/?q={query}";check(s.setSearchTemplate(custom)&&new BrowserProfileStore(m).searchTemplate().equals(custom),"explicit custom persists");check(!s.setSearchTemplate("https://bad.example/"),"bad custom refused");check(s.searchTemplate().equals(custom),"bad custom keeps valid prior choice");
  }
  private static void library(){
    Memory m=new Memory();BrowserProfileStore s=new BrowserProfileStore(m);check(s.recordVisit("https://Example.com:443/a#first","First",10),"first visit");check(s.recordVisit("https://other.example/","Other",20),"second visit");check(s.recordVisit("https://example.com/a#second","Revisit",30),"sameURL revisited");check(s.history().size()==2&&s.history().get(0).at==30,"recent same URL de-duplicated");check(s.updateHistoryTitle("https://EXAMPLE.com/a#third","Late title"),"late title update");check(s.history().size()==2&&s.history().get(0).at==30&&s.history().get(0).title.equals("Late title"),"late title does not create visit or alter timestamp");check(!s.updateHistoryTitle("https://absent.example/","Unexpected"),"unknown title never creates history");
    check(s.putBookmark("https://Example.com:443/a#one","Bookmark",40),"bookmark insert");check(s.putBookmark("https://example.com/a#two","Edited",50),"bookmark update");check(s.bookmarks().size()==1&&s.bookmarks().get(0).at==40&&s.bookmarks().get(0).title.equals("Edited"),"bookmark canonical upsert retains created time");check(s.removeBookmark("https://EXAMPLE.com/a#other")&&s.bookmarks().isEmpty(),"canonical remove");check(!s.removeBookmark("https://absent.example/"),"remove absent no fabricated update");check(!s.recordVisit("file:///secret","No",1)&&!s.recordVisit("https://example.com/","No",-1),"unsafe history rejects");
    for(int i=0;i<503;i++)s.recordVisit("https://example.com/"+i,"Page "+i,i);check(s.history().size()==500&&s.history().get(0).at==502,"bounded most recent history");check(s.clearHistory()&&s.history().isEmpty(),"explicit clear history");check(s.clearBookmarks(),"explicit clear bookmarks");
  }
  private static void corruption(){
    check(BrowserNavigationPolicy.canonicalUrl("https://EXAMPLE.com.:443/%7e/a/%2e%2e/b?q=%7e%2f").equals("https://example.com/~/b?q=~%2F"),"canonical unreserved/default host preserves reserved escapes");
    check(BrowserNavigationPolicy.resolveInput("localhost:8080/a",BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE).equals("https://localhost:8080/a"),"explicit localhost port");
    Memory m=new Memory();BrowserProfileStore s=new BrowserProfileStore(m);String raw="[{\"id\":\"lost\"";m.data.put("tabs",raw);check(s.loadSession().tabs.isEmpty()&&m.data.get("tabs").equals(raw),"malformed JSON retained");m.fail=true;check(!s.saveSession(Arrays.asList(row("new","https://example.com/")),0)&&m.data.get("tabs").equals(raw),"atomic commit failure preserves corrupt original");m.fail=false;check(s.saveSession(Arrays.asList(row("new","https://example.com/")),0)&&m.backed("tabs",raw),"successful recovery saves exact original");
    String unknown="[{\"id\":\"future\",\"url\":\"https://example.com/\",\"future\":{\"version\":3}}]";m.data.put("tabs",unknown);check(s.loadSession().tabs.size()==1&&!s.loadSession().issues.isEmpty(),"future field readable and preserved");check(s.saveSession(s.loadSession().tabs,0)&&m.backed("tabs",unknown),"unknown fields preserved before rewrite");
    String history="[{\"url\":\"https://example.com/\",\"title\":\"Old\",\"at\":100},{\"url\":\"https://EXAMPLE.com:443/#x\",\"at\":90},{\"url\":\"https://private.example/\",\"at\":200,\"private\":true},{\"url\":\"https://bad.example/\",\"at\":\"not-a-number\"}]";m.data.put("history",history);check(s.history().size()==1,"legacy library rejects duplicates/private/bad rows");check(s.updateHistoryTitle("https://example.com/","New")&&m.backed("history",history),"legacy history original retained on title edit");
    String broken="[invalid]";m.data.put("bookmarks",broken);check(s.bookmarks().isEmpty()&&m.data.get("bookmarks").equals(broken),"broken bookmarks readonly");check(s.putBookmark("https://example.com/","Saved",1)&&m.backed("bookmarks",broken),"corrupt bookmark preservation");
    m.data.put("search_template","javascript:{query}");check(s.searchTemplate().equals(BrowserNavigationPolicy.DEFAULT_SEARCH_TEMPLATE)&&m.data.get("search_template").equals("javascript:{query}"),"unsafe saved template not executed or erased");check(s.setSearchTemplate("https://find.example/?q={query}")&&m.backed("search_template","javascript:{query}"),"explicit repair backs invalid template");
    m.data.put("active",Integer.valueOf(99));check(s.saveSession(s.loadSession().tabs,0)&&m.backed("active","99"),"invalid active original preserved with session");
    m.data.put("active","broken-active");String unchangedTabs=(String)m.data.get("tabs");check(!s.saveSession(s.loadSession().tabs,0)&&m.data.get("tabs").equals(unchangedTabs)&&m.data.get("active").equals("broken-active"),"typed corrupt active not overwritten");m.data.put("active",0);
    m.data.put("tabs",Integer.valueOf(7));check(s.loadSession().tabs.isEmpty()&&!s.saveSession(Arrays.asList(row("x","https://example.com/")),0)&&m.data.get("tabs").equals(7),"wrong preference type preserved");
    m.data.put("history",Integer.valueOf(7));check(s.history().isEmpty()&&!s.recordVisit("https://example.com/","No",1)&&m.data.get("history").equals(7),"typed corruption not replaced");
    for(String bad:new String[]{"[{\"id\":\"a\",\"id\":\"b\"}]","[01]","[1.5]","[\"\\ud800\"]","[true] trailing"})rejects(()->BrowserStateJson.parse(bad),"strict JSON");
    String emoji="x".repeat(511)+"😀";m.data.remove("history");check(s.recordVisit("https://example.com/",emoji,1)&&s.history().get(0).title.length()==511,"title truncation does not split surrogate");
  }
}
