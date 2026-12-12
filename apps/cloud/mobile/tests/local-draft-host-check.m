#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <CommonCrypto/CommonDigest.h>
#import <objc/runtime.h>
#include <sqlite3.h>
#include <string.h>
static int pauseAfterInsert=0;
static int pauseAfterCommit=0;
static int fixture_exec(sqlite3 *db,const char *sql,int (*callback)(void *,int,char **,char **),void *context,char **error) { int rc=sqlite3_exec(db,sql,callback,context,error); if(pauseAfterCommit && rc==SQLITE_OK && strcmp(sql,"COMMIT")==0) { puts("COMMITTED_UNACKNOWLEDGED"); fflush(stdout); (void)getchar(); } return rc; }
static int fixture_step(sqlite3_stmt *stmt) {
  int rc=sqlite3_step(stmt); const char *sql=sqlite3_sql(stmt);
  if(pauseAfterInsert && rc==SQLITE_DONE && sql && strncmp(sql,"INSERT INTO local_draft",23)==0) { puts("INSERTED_UNCOMMITTED"); fflush(stdout); (void)getchar(); }
  return rc;
}
#define sqlite3_step fixture_step
#define sqlite3_exec fixture_exec
#import "CloudAtomicClaim.m"
#undef sqlite3_step
#undef sqlite3_exec
#include <unistd.h>

static NSURL *fixtureRoot;
static NSArray<NSURL *> *FixtureURLs(id self, SEL cmd, NSSearchPathDirectory directory, NSSearchPathDomainMask mask) {
  (void)self; (void)cmd; (void)directory; (void)mask; return @[fixtureRoot];
}
int main(int argc, const char **argv) { @autoreleasepool {
  if (argc<3) return 2;
  fixtureRoot=[NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
  Method method=class_getInstanceMethod(NSFileManager.class,@selector(URLsForDirectory:inDomains:)); if(!method) return 3; method_setImplementation(method,(IMP)FixtureURLs);
  NSString *mode=[NSString stringWithUTF8String:argv[2]];
  pauseAfterInsert=[mode isEqualToString:@"interrupt"]; pauseAfterCommit=[mode isEqualToString:@"commitlost"];
  if ([mode isEqualToString:@"random"]) { unsigned char bytes[16]; if(SecRandomCopyBytes(kSecRandomDefault,sizeof(bytes),bytes)!=errSecSuccess)return 4; for(int i=0;i<16;i++)printf("%02x",bytes[i]); puts(""); return 0; }
  if(argc<4)return 5; NSString *identifier=[NSString stringWithUTF8String:argv[3]]; YNXCloudLocalDraft *module=[YNXCloudLocalDraft new]; __block id result=nil;
  RCTPromiseResolveBlock resolve=^(id value){result=value?:NSNull.null;}; RCTPromiseRejectBlock reject=^(NSString *code,NSString *message,NSError *error){(void)code;(void)message;(void)error;result=@"REJECTED";};
  if([mode isEqualToString:@"create"]||[mode isEqualToString:@"interrupt"]||[mode isEqualToString:@"commitlost"]) { NSString *body=(argc>4&&strcmp(argv[4],"alternate")==0)?@"PUBLIC-ALTERNATE":@"PUBLIC-ORIGINAL"; NSData *bytes=[body dataUsingEncoding:NSUTF8StringEncoding]; unsigned char sum[CC_SHA256_DIGEST_LENGTH]; CC_SHA256(bytes.bytes,(CC_LONG)bytes.length,sum); NSMutableString *digest=[NSMutableString new]; for(int i=0;i<CC_SHA256_DIGEST_LENGTH;i++)[digest appendFormat:@"%02x",sum[i]]; [module createDraft:identifier body:body digest:digest resolver:resolve rejecter:reject]; }
  else if([mode isEqualToString:@"read"]) [module readDraft:identifier resolver:resolve rejecter:reject];
  else if([mode isEqualToString:@"list"]) [module listDrafts:identifier resolver:resolve rejecter:reject];
  else if([mode isEqualToString:@"claim"]) [[CloudAtomicClaim new] claim:identifier digest:@"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" resolver:resolve rejecter:reject];
  else return 6;
  if(!result)return 7; NSData *data=[NSJSONSerialization dataWithJSONObject:@{ @"result":result } options:0 error:nil]; if(!data)return 8; fwrite(data.bytes,1,data.length,stdout);puts("");return 0;
} }
