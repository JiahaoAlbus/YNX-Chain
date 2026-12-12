// Both reads must finish before their values are used for login or recovery.
export async function readBootStorage<T>(restore:()=>Promise<T>,pending:()=>Promise<boolean>){
 const restored=await restore();
 const revocationPending=await pending();
 return {restored,revocationPending};
}
