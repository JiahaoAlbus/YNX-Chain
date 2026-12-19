package com.ynxweb4.browser;

import java.net.IDN;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Standard navigation only. No network, Android dependencies, TLS override or provider fallback. */
public final class BrowserNavigationPolicy {
  public static final String DEFAULT_HOME = "https://duckduckgo.com/";
  public static final String DEFAULT_SEARCH_TEMPLATE = "https://duckduckgo.com/?q={query}";
  private BrowserNavigationPolicy() {}

  /** Local refusal only: never resolve an onion name through Standard DNS or search. */
  public static boolean containsOnionTarget(String input) {
    if (input == null) return false;
    String value = input;
    // Refusal only: never use this decoded spelling as a navigation target.
    for (int pass = 0; pass < 3; pass++) {
      value = java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFKC)
          .replace('。', '.').replace('．', '.').replace('｡', '.');
      if (java.util.regex.Pattern.compile("(?i)\\.onion\\.?(?=$|[:/?#\\s])").matcher(value).find()) return true;
      try {
        String decoded = java.net.URLDecoder.decode(value.replace("+", "%2B"), "UTF-8");
        if (decoded.equals(value)) return false;
        value = decoded;
      } catch (IllegalArgumentException | java.io.UnsupportedEncodingException invalid) { return false; }
    }
    return false;
  }

  public static String requireWebUrl(String input) {
    if (input == null || input.isEmpty() || input.length() > 16384 || !input.equals(input.trim()))
      throw new IllegalArgumentException("Invalid URL length or whitespace");
    for (int i=0;i<input.length();i++) {
      char c=input.charAt(i);
      if (Character.isISOControl(c) || Character.isWhitespace(c) || Character.isSpaceChar(c) || c=='\\')
        throw new IllegalArgumentException("Unsafe URL character");
      if (Character.isHighSurrogate(c)) {
        if (++i>=input.length() || !Character.isLowSurrogate(input.charAt(i))) throw new IllegalArgumentException("Invalid Unicode");
      } else if (Character.isLowSurrogate(c)) throw new IllegalArgumentException("Invalid Unicode");
    }
    if (input.toLowerCase(Locale.ROOT).matches(".*%(?:0[0-9a-f]|1[0-9a-f]|7f).*") )
      throw new IllegalArgumentException("Encoded control character");
    try {
      URI u=new URI(input);
      String scheme=u.getScheme()==null?"":u.getScheme().toLowerCase(Locale.ROOT);
      if ((!scheme.equals("http")&&!scheme.equals("https")) || u.isOpaque() || u.getRawAuthority()==null
          || u.getRawUserInfo()!=null || u.getRawAuthority().contains("@") || u.getRawAuthority().contains("%"))
        throw new IllegalArgumentException("Only HTTP(S) without credentials is allowed");
      String authority=u.getRawAuthority(), host;int port=-1;
      if (authority.startsWith("[")) {
        int end=authority.indexOf(']');if(end<0)throw new IllegalArgumentException("Invalid IPv6");
        host=authority.substring(0,end+1);
        String rest=authority.substring(end+1);
        if(!rest.isEmpty()){if(!rest.matches(":[0-9]{1,5}"))throw new IllegalArgumentException("Invalid port");port=Integer.parseInt(rest.substring(1));}
        new URI(scheme+"://"+host+"/").parseServerAuthority();
      } else {
        int colon=authority.lastIndexOf(':');host=colon<0?authority:authority.substring(0,colon);
        if(colon>=0){String value=authority.substring(colon+1);if(!value.matches("[0-9]{1,5}"))throw new IllegalArgumentException("Invalid port");port=Integer.parseInt(value);}
        host=IDN.toASCII(host,IDN.USE_STD3_ASCII_RULES).toLowerCase(Locale.ROOT);
        if(host.endsWith(".")&&!host.endsWith(".."))host=host.substring(0,host.length()-1);
        if(host.isEmpty() || host.length()>253 || host.endsWith(".."))throw new IllegalArgumentException("Invalid host");
      }
      if (host.equals("onion") || host.endsWith(".onion"))
        throw new IllegalArgumentException("Tor/Nym unavailable; onion navigation blocked locally");
      if(port==0 || port>65535)throw new IllegalArgumentException("Invalid port");
      if((scheme.equals("https")&&port==443)||(scheme.equals("http")&&port==80))port=-1;
      String rawPath=u.getRawPath();if(rawPath==null||rawPath.isEmpty())rawPath="/";
      String value=scheme+"://"+host.toLowerCase(Locale.ROOT)+(port<0?"":":"+port)+rawPath
        +(u.getRawQuery()==null?"":"?"+u.getRawQuery())+(u.getRawFragment()==null?"":"#"+u.getRawFragment());
      URI checked=new URI(value).normalize();checked.parseServerAuthority();return checked.toASCIIString();
    } catch (URISyntaxException | NumberFormatException e) { throw new IllegalArgumentException("Invalid web URL",e); }
  }

  /** Library identity ignores fragment, normalizes host/default port/path, and preserves query order. */
  public static String canonicalUrl(String input) {
    String value=requireWebUrl(input);int fragment=value.indexOf('#');if(fragment>=0)value=value.substring(0,fragment);
    StringBuilder normalized=new StringBuilder();
    for(int i=0;i<value.length();i++){char c=value.charAt(i);if(c=='%'&&i+2<value.length()){
      int n=Integer.parseInt(value.substring(i+1,i+3),16);boolean unreserved=n>='a'&&n<='z'||n>='A'&&n<='Z'||n>='0'&&n<='9'||n=='-'||n=='_'||n=='.'||n=='~';
      if(unreserved)normalized.append((char)n);else normalized.append('%').append(value.substring(i+1,i+3).toUpperCase(Locale.ROOT));i+=2;
    }else normalized.append(c);}
    return URI.create(normalized.toString()).normalize().toASCIIString();
  }

  public static String requireSearchTemplate(String template) {
    if(template==null || template.length()>8192)throw new IllegalArgumentException("Missing search template");
    int token=template.indexOf("{query}");
    if(token<0 || template.indexOf("{query}",token+1)>=0 || template.replace("{query}","").contains("{")
        || template.replace("{query}","").contains("}"))throw new IllegalArgumentException("Exactly one query token required");
    String marker="YNXQueryPlaceholder9";String checked=requireWebUrl(template.replace("{query}",marker));
    URI uri=URI.create(checked);
    if(!"https".equals(uri.getScheme()) || uri.getRawFragment()!=null || uri.getRawQuery()==null)
      throw new IllegalArgumentException("Search requires HTTPS query without fragment");
    boolean found=false;
    for(String field:uri.getRawQuery().split("&",-1)) {
      int equals=field.indexOf('=');
      if(equals>0 && field.substring(equals+1).equals(marker) && !field.substring(0,equals).contains(marker))found=true;
    }
    if(!found || checked.indexOf(marker)!=checked.lastIndexOf(marker))throw new IllegalArgumentException("Query token must be one complete query value");
    return checked.replace(marker,"{query}");
  }

  public static final class Target {
    public final String url;
    public final boolean search;
    private Target(String url, boolean search) { this.url = url; this.search = search; }
  }

  public static String resolveInput(String input, String template) {
    return resolveTarget(input, template).url;
  }

  public static Target resolveTarget(String input,String template) {
    if(input==null)throw new IllegalArgumentException("Missing input");String value=input.trim();
    if (containsOnionTarget(value)) throw new IllegalArgumentException("Tor/Nym unavailable; onion input is not sent to search");
    if(value.isEmpty() || value.length()>8192)throw new IllegalArgumentException("Empty or oversized input");
    if(value.matches("(?i)^https?://.*"))return new Target(requireWebUrl(value), false);
    boolean address=!value.matches(".*\\s.*") && (value.contains(".")||value.equals("localhost")||value.startsWith("localhost:")||value.startsWith("["));
    if(value.matches("^[A-Za-z][A-Za-z0-9+.-]*:.*") && !value.matches("^(?:[^/:]+\\.[^/:]+|localhost):[0-9]+(?:/.*)?$"))
      throw new IllegalArgumentException("Unsupported URL scheme");
    if(address)return new Target(requireWebUrl("https://"+value), false);
    return new Target(requireSearchTemplate(template).replace("{query}",encodeQuery(value)), true);
  }

  private static String encodeQuery(String value) {
    // Validate scalar Unicode before UTF-8 encoding; Java's encoder otherwise replaces malformed input.
    for(int i=0;i<value.length();i++){char c=value.charAt(i);if(Character.isISOControl(c))throw new IllegalArgumentException("Control character");
      if(Character.isHighSurrogate(c)){if(++i>=value.length()||!Character.isLowSurrogate(value.charAt(i)))throw new IllegalArgumentException("Invalid Unicode");}
      else if(Character.isLowSurrogate(c))throw new IllegalArgumentException("Invalid Unicode");}
    StringBuilder out=new StringBuilder();char[]hex="0123456789ABCDEF".toCharArray();
    for(byte b:value.getBytes(StandardCharsets.UTF_8)){int c=b&255;if(c>='a'&&c<='z'||c>='A'&&c<='Z'||c>='0'&&c<='9'||c=='-'||c=='_'||c=='.'||c=='~')out.append((char)c);else out.append('%').append(hex[c>>>4]).append(hex[c&15]);}return out.toString();
  }
}
