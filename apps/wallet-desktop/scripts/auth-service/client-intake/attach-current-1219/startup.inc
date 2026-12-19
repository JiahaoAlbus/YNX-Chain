if(originalPairSessionV4Startup.configured&&originalServerDeviceCurrent&&
   originalDeviceV4ServerCurrentStartupStatus(originalServerDeviceCurrent).configured){
  try{await retainWalletIntake(originalServerDeviceCurrent)}
  catch{emitEvent({event:'wallet_v4_intake_unavailable',level:'info',service:'ynx-wallet-gatewayd',configured:false})}
}
