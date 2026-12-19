import {createContext, useContext, useEffect, useLayoutEffect, useRef, type ReactNode} from "react";
import {Animated, Easing, Pressable, type PressableProps, type StyleProp, type ViewStyle} from "react-native";

export const ReduceMotion = createContext(true);
const AnimatedPress = Animated.createAnimatedComponent(Pressable);
type TouchProps = Omit<PressableProps, "style" | "children" | "onPressIn" | "onPressOut"> & {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

// The native press event is always the only action. Animation completions never dispatch.
export function ActionTouch({style, children, ...props}: TouchProps) {
  const reduce = useContext(ReduceMotion);
  const pressure = useRef(new Animated.Value(0)).current;
  useEffect(() => () => pressure.stopAnimation(), [pressure]);
  useLayoutEffect(() => {
    if (reduce || props.disabled) pressure.setValue(0);
  }, [pressure, reduce, props.disabled]);
  const respond = (pressed: boolean) => {
    if (reduce) {
      pressure.setValue(pressed ? 1 : 0);
      return;
    }
    Animated.timing(pressure, {
      toValue: pressed ? 1 : 0,
      duration: pressed ? 75 : 155,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start();
  };
  return (
    <AnimatedPress {...props} onPressIn={() => respond(true)} onPressOut={() => respond(false)}
      style={[style, {
        opacity: props.disabled ? 0.55 : pressure.interpolate({inputRange: [0, 1], outputRange: [1, 0.79]}),
        transform: [{scale: reduce ? 1 : pressure.interpolate({inputRange: [0, 1], outputRange: [1, 0.977]})}],
      }]}>
      {children}
    </AnimatedPress>
  );
}

// A single, current subtree enters in place. Never retain a previous account or
// outgoing view to animate it away, and never defer the handoff to a callback.
export function PageIn({children, page, style}: {children: ReactNode; page?: string; style?: StyleProp<ViewStyle>}) {
  const reduce = useContext(ReduceMotion);
  const progress = useRef(new Animated.Value(1)).current;
  useLayoutEffect(() => {
    if (reduce) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const anim = Animated.timing(progress, {
      toValue: 1, duration: 200, easing: Easing.out(Easing.cubic),
      useNativeDriver: true, isInteraction: false,
    });
    anim.start();
    return () => anim.stop();
  }, [page, progress, reduce]);
  return (
    <Animated.View style={[style, !reduce && {
      opacity: progress.interpolate({inputRange: [0, 1], outputRange: [0.84, 1]}),
      transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: [6, 0]})}],
    }]}>
      {children}
    </Animated.View>
  );
}
