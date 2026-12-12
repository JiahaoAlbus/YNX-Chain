#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>
#import <sqlite3.h>
#import <string.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>
#import <errno.h>

// Candidate only: the JS path remains disabled until both platforms qualify.
@interface CloudAtomicClaim : NSObject <RCTBridgeModule>
@end

// Independent, non-authoritative local drafts. Never consulted by claim or send.
@interface YNXCloudLocalDraft : NSObject <RCTBridgeModule>
@end
@implementation YNXCloudLocalDraft
RCT_EXPORT_MODULE(YNXCloudLocalDraft)
+ (BOOL)requiresMainQueueSetup { return NO; }
static BOOL CloudDraftSidecarsClear(NSString *path) {
  for (NSString *suffix in @[@"-journal", @"-wal", @"-shm"]) { struct stat st; if (lstat([[path stringByAppendingString:suffix] fileSystemRepresentation], &st)==0 || errno!=ENOENT) return NO; } return YES;
}
static int CloudDraftProgress(void *context) { int *remaining=(int *)context; return --(*remaining)<=0; }
static sqlite3 *CloudDraftOpen(BOOL create) {
  NSURL *support = [[[NSFileManager defaultManager] URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask] firstObject];
  if (!support) return NULL;
  if (create && ![[NSFileManager defaultManager] createDirectoryAtURL:support withIntermediateDirectories:YES attributes:nil error:nil]) return NULL;
  NSURL *file = [support URLByAppendingPathComponent:@"cloud-multipart-local-drafts-v1.sqlite3"]; const char *path = file.fileSystemRepresentation;
  BOOL fresh = NO; if (create) { int fd = open(path, O_CREAT|O_EXCL|O_WRONLY|O_NOFOLLOW, 0600); if (fd >= 0) { fresh = YES; if (close(fd) != 0 || !CloudDraftSidecarsClear(file.path)) return NULL; } else if (errno != EEXIST) return NULL; }
  struct stat st; if (lstat(path, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1) return NULL;
  sqlite3 *db = NULL; if (sqlite3_open_v2(path, &db, (create ? SQLITE_OPEN_READWRITE : SQLITE_OPEN_READONLY)|SQLITE_OPEN_FULLMUTEX|SQLITE_OPEN_NOFOLLOW, NULL) != SQLITE_OK) { if (db) sqlite3_close(db); return NULL; }
  sqlite3_busy_timeout(db, 5000); const char *schema = "CREATE TABLE local_draft (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL)";
  if (fresh && sqlite3_exec(db,schema,NULL,NULL,NULL)!=SQLITE_OK) { sqlite3_close(db); return NULL; }
  sqlite3_stmt *stmt = NULL; BOOL valid = sqlite3_prepare_v2(db,"SELECT sql FROM sqlite_master WHERE type='table' AND name='local_draft'",-1,&stmt,NULL)==SQLITE_OK && sqlite3_step(stmt)==SQLITE_ROW;
  const unsigned char *actual = valid ? sqlite3_column_text(stmt,0) : NULL; valid = actual && strcmp((const char *)actual,schema)==0 && sqlite3_step(stmt)==SQLITE_DONE; if (stmt) sqlite3_finalize(stmt);
  stmt=NULL; if (valid) { valid=sqlite3_prepare_v2(db,"SELECT count(*) FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'",-1,&stmt,NULL)==SQLITE_OK && sqlite3_step(stmt)==SQLITE_ROW && sqlite3_column_int(stmt,0)==1 && sqlite3_step(stmt)==SQLITE_DONE; if (stmt) sqlite3_finalize(stmt); }
  stmt=NULL; if (valid) { int budget=200; sqlite3_progress_handler(db,1000,CloudDraftProgress,&budget); valid=sqlite3_prepare_v2(db,"PRAGMA quick_check(1)",-1,&stmt,NULL)==SQLITE_OK && sqlite3_step(stmt)==SQLITE_ROW; const unsigned char *check=valid?sqlite3_column_text(stmt,0):NULL; valid=check&&strcmp((const char *)check,"ok")==0&&sqlite3_step(stmt)==SQLITE_DONE; if (stmt) sqlite3_finalize(stmt); sqlite3_progress_handler(db,0,NULL,NULL); }
  if (!valid || (create && sqlite3_exec(db,"PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;",NULL,NULL,NULL)!=SQLITE_OK)) { sqlite3_close(db); return NULL; } return db;
}
static BOOL CloudDraftID(NSString *value, NSString *pattern) { return [value isKindOfClass:NSString.class] && [value rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound; }
RCT_REMAP_METHOD(create, createDraft:(NSString *)identifier body:(NSString *)body digest:(NSString *)digest resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  (void)reject; if (![identifier isKindOfClass:NSString.class] || ![digest isKindOfClass:NSString.class] || identifier.length!=32 || digest.length!=64 || !CloudDraftID(identifier,@"^[0-9a-f]{32}$") || !CloudDraftID(digest,@"^[0-9a-f]{64}$") || ![body isKindOfClass:NSString.class] || [body lengthOfBytesUsingEncoding:NSUTF8StringEncoding] == 0 || [body lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 8192) { resolve(@"UNKNOWN"); return; }
  sqlite3 *db=CloudDraftOpen(YES); if (!db) { resolve(@"UNKNOWN"); return; } sqlite3_stmt *stmt=NULL; NSString *result=@"UNKNOWN";
  if (sqlite3_exec(db,"BEGIN IMMEDIATE",NULL,NULL,NULL)==SQLITE_OK) {
    if (sqlite3_prepare_v2(db,"INSERT INTO local_draft(id,body,digest) VALUES(?,?,?)",-1,&stmt,NULL)==SQLITE_OK && sqlite3_bind_text(stmt,1,identifier.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_bind_text(stmt,2,body.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_bind_text(stmt,3,digest.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK) { int rc=sqlite3_step(stmt); if (rc==SQLITE_CONSTRAINT) result=@"EXISTS"; else if (rc==SQLITE_DONE) result=@"STORED"; }
    if (stmt) { sqlite3_finalize(stmt); stmt=NULL; } if ([result isEqualToString:@"STORED"]) { if (sqlite3_exec(db,"COMMIT",NULL,NULL,NULL)!=SQLITE_OK) result=@"UNKNOWN"; } else sqlite3_exec(db,"ROLLBACK",NULL,NULL,NULL);
  }
  if (sqlite3_close(db)!=SQLITE_OK) result=@"UNKNOWN"; resolve(result);
}
RCT_REMAP_METHOD(read, readDraft:(NSString *)identifier resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  (void)reject; if (![identifier isKindOfClass:NSString.class] || identifier.length!=32 || !CloudDraftID(identifier,@"^[0-9a-f]{32}$")) { resolve(nil); return; } sqlite3 *db=CloudDraftOpen(NO); if (!db) { resolve(nil); return; } sqlite3_stmt *stmt=NULL; NSDictionary *result=nil;
  if (sqlite3_prepare_v2(db,"SELECT body,digest FROM local_draft WHERE id=? AND length(CAST(body AS BLOB)) BETWEEN 1 AND 8192 AND length(digest)=64",-1,&stmt,NULL)==SQLITE_OK && sqlite3_bind_text(stmt,1,identifier.UTF8String,-1,SQLITE_TRANSIENT)==SQLITE_OK && sqlite3_step(stmt)==SQLITE_ROW) { const unsigned char *b=sqlite3_column_text(stmt,0),*d=sqlite3_column_text(stmt,1); int n=sqlite3_column_bytes(stmt,0); if (b&&d&&n>0&&n<=8192) { NSString *body=[[NSString alloc] initWithBytes:b length:(NSUInteger)n encoding:NSUTF8StringEncoding]; NSString *digest=[NSString stringWithUTF8String:(const char *)d]; if (body&&CloudDraftID(digest,@"^[0-9a-f]{64}$")&&sqlite3_step(stmt)==SQLITE_DONE) result=@{@"body":body,@"digest":digest}; } }
  if (stmt) sqlite3_finalize(stmt); if (sqlite3_close(db)!=SQLITE_OK) result=nil; resolve(result);
}
// A cursor is only a local scan position, never a claim or authority.
RCT_REMAP_METHOD(list, listDrafts:(NSString *)after resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  (void)reject; if (![after isKindOfClass:NSString.class] || (after.length && (after.length!=32 || !CloudDraftID(after,@"^[0-9a-f]{32}$")))) { resolve(nil); return; }
  sqlite3 *db=CloudDraftOpen(NO); if (!db) { resolve(nil); return; } sqlite3_stmt *stmt=NULL; NSDictionary *result=nil; NSMutableArray<NSString *> *ids=[NSMutableArray new]; BOOL valid=YES;
  if (sqlite3_prepare_v2(db,"SELECT id FROM local_draft WHERE id > ? ORDER BY id COLLATE BINARY LIMIT 33",-1,&stmt,NULL)!=SQLITE_OK || sqlite3_bind_text(stmt,1,after.UTF8String,-1,SQLITE_TRANSIENT)!=SQLITE_OK) valid=NO;
  if (valid) { int rc; while ((rc=sqlite3_step(stmt))==SQLITE_ROW) { const unsigned char *raw=sqlite3_column_text(stmt,0); NSString *value=raw?[NSString stringWithUTF8String:(const char *)raw]:nil; if (value.length!=32 || !CloudDraftID(value,@"^[0-9a-f]{32}$")) { valid=NO; break; } [ids addObject:value]; } if (rc!=SQLITE_DONE) valid=NO; }
  if (stmt) sqlite3_finalize(stmt); if (sqlite3_close(db)!=SQLITE_OK) valid=NO;
  if (valid) { NSString *next=@""; if (ids.count>32) { [ids removeLastObject]; next=ids.lastObject; } result=@{@"ids":ids,@"next":next}; } resolve(result);
}
@end

@implementation CloudAtomicClaim
RCT_EXPORT_MODULE(YNXCloudAtomicClaim)
// The JS switch alone does not qualify direct native bridge calls.
static const BOOL CloudNativeClaimQualified = NO;

+ (BOOL)requiresMainQueueSetup { return NO; }

// Read-only diagnostics cannot prove that history was never lost or rolled back.
RCT_REMAP_METHOD(historyStatus, historyStatusWithResolver:(RCTPromiseResolveBlock)resolve
                 rejecter:(RCTPromiseRejectBlock)reject)
{
  (void)reject;
  NSURL *support = [[[NSFileManager defaultManager] URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask] firstObject];
  if (!support) { resolve(@"UNKNOWN"); return; }
  NSURL *file = [support URLByAppendingPathComponent:@"cloud-original-claim-v1.db" isDirectory:NO];
  sqlite3 *db = NULL; sqlite3_stmt *stmt = NULL; NSString *result = @"UNKNOWN";
  if (sqlite3_open_v2(file.fileSystemRepresentation, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX, NULL) != SQLITE_OK) goto done;
  sqlite3_busy_timeout(db, 5000);
  if (sqlite3_prepare_v2(db, "SELECT sql FROM sqlite_master WHERE type='table' AND name='original_claim'", -1, &stmt, NULL) != SQLITE_OK || sqlite3_step(stmt) != SQLITE_ROW) goto done;
  const unsigned char *schema = sqlite3_column_text(stmt, 0);
  if (!schema || strcmp((const char *)schema, "CREATE TABLE original_claim (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL)") != 0 || sqlite3_step(stmt) != SQLITE_DONE) goto done;
  sqlite3_finalize(stmt); stmt = NULL;
  if (sqlite3_prepare_v2(db, "PRAGMA quick_check(1)", -1, &stmt, NULL) != SQLITE_OK || sqlite3_step(stmt) != SQLITE_ROW) goto done;
  const unsigned char *integrity = sqlite3_column_text(stmt, 0);
  if (!integrity || strcmp((const char *)integrity, "ok") != 0 || sqlite3_step(stmt) != SQLITE_DONE) goto done;
  result = @"PRESENT_UNVERIFIED";
done:
  if (stmt) sqlite3_finalize(stmt);
  if (db && sqlite3_close(db) != SQLITE_OK) result = @"UNKNOWN";
  resolve(result);
}

RCT_REMAP_METHOD(claim, claim:(NSString *)requestID digest:(NSString *)digest
                 resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  (void)reject;
  if (!CloudNativeClaimQualified) { resolve(@"UNKNOWN"); return; }
  NSRegularExpression *idPattern = [NSRegularExpression regularExpressionWithPattern:@"^[0-9a-f]{32}$" options:0 error:nil];
  NSRegularExpression *digestPattern = [NSRegularExpression regularExpressionWithPattern:@"^[0-9a-f]{64}$" options:0 error:nil];
  if (![requestID isKindOfClass:NSString.class] || ![digest isKindOfClass:NSString.class] ||
      [idPattern numberOfMatchesInString:requestID options:0 range:NSMakeRange(0, requestID.length)] != 1 ||
      [digestPattern numberOfMatchesInString:digest options:0 range:NSMakeRange(0, digest.length)] != 1) {
    resolve(@"UNKNOWN"); return;
  }
  NSURL *support = [[[NSFileManager defaultManager] URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask] firstObject];
  if (!support) { resolve(@"UNKNOWN"); return; }
  NSURL *file = [support URLByAppendingPathComponent:@"cloud-original-claim-v1.db" isDirectory:NO];
  sqlite3 *db = NULL; sqlite3_stmt *stmt = NULL; BOOL inTransaction = NO;
  NSString *result = @"UNKNOWN";
  // A missing database could be lost claim history, so never recreate it here.
  if (sqlite3_open_v2(file.fileSystemRepresentation, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, NULL) != SQLITE_OK) goto done;
  sqlite3_busy_timeout(db, 5000);
  if (sqlite3_exec(db, "PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;", NULL, NULL, NULL) != SQLITE_OK) goto done;
  if (sqlite3_prepare_v2(db, "SELECT sql FROM sqlite_master WHERE type='table' AND name='original_claim'", -1, &stmt, NULL) != SQLITE_OK || sqlite3_step(stmt) != SQLITE_ROW) goto done;
  const unsigned char *schema = sqlite3_column_text(stmt, 0);
  if (!schema || strcmp((const char *)schema, "CREATE TABLE original_claim (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL)") != 0 || sqlite3_step(stmt) != SQLITE_DONE) goto done;
  sqlite3_finalize(stmt); stmt = NULL;
  if (sqlite3_prepare_v2(db, "PRAGMA synchronous", -1, &stmt, NULL) != SQLITE_OK) goto done;
  if (sqlite3_step(stmt) != SQLITE_ROW || sqlite3_column_int(stmt, 0) != 2) goto done;
  sqlite3_finalize(stmt); stmt = NULL;
  if (sqlite3_exec(db, "BEGIN IMMEDIATE", NULL, NULL, NULL) != SQLITE_OK) goto done;
  inTransaction = YES;
  if (sqlite3_prepare_v2(db, "INSERT OR IGNORE INTO original_claim(id,digest) VALUES(?,?)", -1, &stmt, NULL) != SQLITE_OK) goto done;
  if (sqlite3_bind_text(stmt, 1, requestID.UTF8String, -1, SQLITE_TRANSIENT) != SQLITE_OK ||
      sqlite3_bind_text(stmt, 2, digest.UTF8String, -1, SQLITE_TRANSIENT) != SQLITE_OK || sqlite3_step(stmt) != SQLITE_DONE) goto done;
  int inserted = sqlite3_changes(db);
  sqlite3_finalize(stmt); stmt = NULL;
  if (sqlite3_prepare_v2(db, "SELECT digest FROM original_claim WHERE id=?", -1, &stmt, NULL) != SQLITE_OK ||
      sqlite3_bind_text(stmt, 1, requestID.UTF8String, -1, SQLITE_TRANSIENT) != SQLITE_OK || sqlite3_step(stmt) != SQLITE_ROW) goto done;
  const unsigned char *stored = sqlite3_column_text(stmt, 0);
  if (!stored || ![digest isEqualToString:[NSString stringWithUTF8String:(const char *)stored]] || sqlite3_step(stmt) != SQLITE_DONE) goto done;
  sqlite3_finalize(stmt); stmt = NULL;
  if (sqlite3_exec(db, "COMMIT", NULL, NULL, NULL) != SQLITE_OK) goto done;
  inTransaction = NO;
  result = inserted == 1 ? @"CLAIMED" : @"EXISTS";
done:
  if (stmt) sqlite3_finalize(stmt);
  if (db && inTransaction) sqlite3_exec(db, "ROLLBACK", NULL, NULL, NULL);
  if (db) sqlite3_close(db);
  resolve(result);
}
@end
