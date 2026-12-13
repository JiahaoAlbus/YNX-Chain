import {Platform} from 'react-native';
import {requireOptionalNativeModule} from 'expo-modules-core';
import type {OwnDirectoryAction,OwnDirectoryModule} from './ownDirectory';
type ScopedDirectory = {
 observeOwnDeviceDirectoryForAccount(action:OwnDirectoryAction,account:string):Promise<unknown>;
};
export function loadOwnDirectoryModule():OwnDirectoryModule|null{
 if(Platform.OS!=='android')return null;
 const module=requireOptionalNativeModule<ScopedDirectory>('YNXSocialCryptoEngine');
 if(!module||typeof module.observeOwnDeviceDirectoryForAccount!=='function')return null;
 return {observeOwnDeviceDirectory:(action,account)=>module.observeOwnDeviceDirectoryForAccount(action,account)};
}
