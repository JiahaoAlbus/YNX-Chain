package com.ynxweb4.browser;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Small bounded JSON codec for the existing local v2 preference arrays; no Android runtime. */
final class BrowserStateJson {
  private BrowserStateJson() {}
  static Object parse(String text) {
    if(text==null||text.length()>2_000_000)throw new IllegalArgumentException("Oversized JSON");
    Parser p=new Parser(text);Object value=p.value(0);p.space();if(p.i!=text.length())throw p.bad();return value;
  }
  static String stringify(Object value) {StringBuilder b=new StringBuilder();write(b,value);return b.toString();}
  private static void write(StringBuilder b,Object value) {
    if(value==null){b.append("null");return;}
    if(value instanceof String){b.append('"');String s=(String)value;for(int i=0;i<s.length();i++){
      char c=s.charAt(i);if(c=='"'||c=='\\')b.append('\\').append(c);else if(c<32)b.append(String.format(java.util.Locale.ROOT,"\\u%04x",(int)c));else b.append(c);
    }b.append('"');return;}
    if(value instanceof Boolean||value instanceof Long||value instanceof Integer){b.append(value);return;}
    if(value instanceof List){b.append('[');boolean comma=false;for(Object x:(List<?>)value){if(comma)b.append(',');write(b,x);comma=true;}b.append(']');return;}
    if(value instanceof Map){b.append('{');boolean comma=false;for(Map.Entry<?,?>e:((Map<?,?>)value).entrySet()){
      if(!(e.getKey() instanceof String))throw new IllegalArgumentException("Invalid JSON key");if(comma)b.append(',');write(b,e.getKey());b.append(':');write(b,e.getValue());comma=true;
    }b.append('}');return;}
    throw new IllegalArgumentException("Unsupported JSON value");
  }
  private static final class Parser {
    final String s;int i,nodes;Parser(String s){this.s=s;}
    IllegalArgumentException bad(){return new IllegalArgumentException("Invalid local JSON at "+i);}
    void space(){while(i<s.length()&&(s.charAt(i)==' '||s.charAt(i)=='\n'||s.charAt(i)=='\r'||s.charAt(i)=='\t'))i++;}
    Object value(int depth){if(depth>24||++nodes>20000)throw bad();space();if(i>=s.length())throw bad();char c=s.charAt(i);
      if(c=='"')return string();if(c=='['){i++;List<Object>v=new ArrayList<>();space();if(take(']'))return v;do{v.add(value(depth+1));space();if(take(']'))return v;}while(take(','));throw bad();}
      if(c=='{'){i++;Map<String,Object>v=new LinkedHashMap<>();space();if(take('}'))return v;do{space();if(i>=s.length()||s.charAt(i)!='"')throw bad();String k=string();space();if(!take(':')||v.containsKey(k))throw bad();v.put(k,value(depth+1));space();if(take('}'))return v;}while(take(','));throw bad();}
      if(s.startsWith("true",i)){i+=4;return true;}if(s.startsWith("false",i)){i+=5;return false;}if(s.startsWith("null",i)){i+=4;return null;}
      int start=i;if(c=='-')i++;if(i>=s.length())throw bad();if(s.charAt(i)=='0')i++;else{if(s.charAt(i)<'1'||s.charAt(i)>'9')throw bad();while(i<s.length()&&Character.isDigit(s.charAt(i)))i++;}
      // Existing timestamps are integral; unsupported/future number syntax is preserved as raw recovery data.
      try{return Long.valueOf(s.substring(start,i));}catch(NumberFormatException e){throw bad();}
    }
    boolean take(char c){if(i<s.length()&&s.charAt(i)==c){i++;return true;}return false;}
    String string(){i++;StringBuilder b=new StringBuilder();boolean closed=false;while(i<s.length()){
      char c=s.charAt(i++);if(c=='"'){closed=true;break;}if(c<32)throw bad();if(c=='\\'){
        if(i>=s.length())throw bad();char e=s.charAt(i++);switch(e){case '"':case '\\':case '/':b.append(e);break;case 'b':b.append('\b');break;case 'f':b.append('\f');break;case 'n':b.append('\n');break;case 'r':b.append('\r');break;case 't':b.append('\t');break;case 'u':
          if(i+4>s.length())throw bad();try{b.append((char)Integer.parseInt(s.substring(i,i+4),16));}catch(NumberFormatException x){throw bad();}i+=4;break;default:throw bad();}
      }else b.append(c);
    }if(!closed)throw bad();String result=b.toString();for(int j=0;j<result.length();j++){char c=result.charAt(j);if(Character.isHighSurrogate(c)){if(++j>=result.length()||!Character.isLowSurrogate(result.charAt(j)))throw bad();}else if(Character.isLowSurrogate(c))throw bad();}return result;}
  }
}
