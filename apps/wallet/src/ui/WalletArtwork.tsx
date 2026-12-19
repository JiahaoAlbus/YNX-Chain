import {memo, type ReactNode} from "react";
import {StyleSheet, View} from "react-native";
import Svg, {Circle, Defs, G, LinearGradient, Path, Rect, Stop} from "react-native-svg";

// Static engraving. It has no dependence on the account, network or balance.
const threads = Array.from({length: 26}, (_, i) =>
  `M 76 ${242 - i * 2.75} C 216 ${245 - i * 6.6}, 275 ${17 + i * 6}, 444 ${-44 + i * 6.9}`
);

export const BalancePattern = memo(function BalancePattern() {
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" viewBox="0 0 400 210" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="blue" x1="0%" y1="0%" x2="98%" y2="42%">
            <Stop offset="0%" stopColor="#002FA7" />
            <Stop offset="100%" stopColor="#1242BF" />
          </LinearGradient>
          <LinearGradient id="etch" x1="18%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor="#8AE1FF" stopOpacity={0} />
            <Stop offset="100%" stopColor="#A4E9FF" stopOpacity={0.42} />
          </LinearGradient>
        </Defs>
        <Rect width="400" height="210" fill="url(#blue)"/>
        <G fill="none" stroke="url(#etch)" strokeWidth={0.9}>
          {threads.map(d => <Path key={d} d={d} />)}
        </G>
      </Svg>
    </View>
  );
});

// A compact focal point on entry screens. Keep the original project mark in the header.
export function EntryArtwork({children}: {children: ReactNode}) {
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={art.entry}>
      <Svg width={152} height={132} viewBox="0 0 152 132" style={StyleSheet.absoluteFill}>
        <G fill="none" stroke="#BAD0FF" strokeWidth={0.85}>
          {Array.from({length: 12}, (_, i) =>
            <Circle key={i} cx={76} cy={66} r={50 + i * 1.25} opacity={1 - i / 14}/>
          )}
        </G>
      </Svg>
      <View style={art.medallion}>{children}</View>
    </View>
  );
}

const art = StyleSheet.create({
  entry:{width:152,height:132,alignItems:"center",justifyContent:"center",marginBottom:20},
  medallion:{width:88,height:88,borderRadius:44,alignItems:"center",justifyContent:"center",backgroundColor:"#EDF3FF"},
});
