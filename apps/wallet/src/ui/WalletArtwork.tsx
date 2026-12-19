import type {ReactNode} from "react";
import {StyleSheet,View} from "react-native";

// Decorative entry icon. The original YNX mark remains in the header.
export function EntryArtwork({children}:{children:ReactNode}){
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={art.entry}>
    {children}
  </View>;
}
const art=StyleSheet.create({
  entry:{minHeight:44,alignItems:"center",justifyContent:"center",marginBottom:14},
});
