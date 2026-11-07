import "@walletconnect/react-native-compat";
import "./src/walletConnect/nativeRelayDiagnosticsBootstrap";
import "./native/selected-original-host/appBoot";
import { registerRootComponent } from "expo";
import App from "./App";
registerRootComponent(App);
