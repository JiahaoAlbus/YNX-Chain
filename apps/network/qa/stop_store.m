#import "stop_store.h"
#import "stop_record.h"
#import <fcntl.h>
#import <sys/stat.h>
#import <sys/file.h>
#import <dirent.h>
#import <unistd.h>
#import <errno.h>
static const char *const oldOriginal="node-stop-original.json",*const oldPending=".node-stop-original.pending";
static BOOL same(struct stat a,struct stat b){return a.st_dev==b.st_dev&&a.st_ino==b.st_ino&&a.st_uid==b.st_uid&&a.st_mode==b.st_mode;}
static BOOL safeDir(struct stat s){return S_ISDIR(s.st_mode)&&s.st_uid==geteuid()&&(s.st_mode&07777)==0700;}
static BOOL safeFile(struct stat s){return S_ISREG(s.st_mode)&&s.st_uid==geteuid()&&(s.st_mode&07777)==0600&&s.st_nlink==1&&s.st_size>0&&s.st_size<=16384;}
static BOOL timesSame(struct stat a,struct stat b){return a.st_size==b.st_size&&a.st_mtimespec.tv_sec==b.st_mtimespec.tv_sec&&a.st_mtimespec.tv_nsec==b.st_mtimespec.tv_nsec&&a.st_ctimespec.tv_sec==b.st_ctimespec.tv_sec&&a.st_ctimespec.tv_nsec==b.st_ctimespec.tv_nsec;}
static BOOL validStopID(id v){return [v isKindOfClass:NSString.class]&&[v length]==34&&[v hasPrefix:@"n_"]&&[[v substringFromIndex:2]rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"]invertedSet]].location==NSNotFound;}
static NSDictionary *recordIntent(NSDictionary *row){id req=row[@"request"],payload=[req isKindOfClass:NSDictionary.class]?req[@"payload"]:nil;if([req[@"operation"]isEqual:@"node_stop_original_v2"])return [payload isKindOfClass:NSDictionary.class]?payload[@"intent"]:nil;return payload;}
@interface QANodeStopStore(){int _dir;NSString *_path;struct stat _originalDir;}
@end
@implementation QANodeStopStore
-(instancetype)initWithExistingPrivateDirectory:(NSString *)path{
 if(!(self=[super init]))return nil;_dir=-1;
 if(![path isKindOfClass:NSString.class]||!path.isAbsolutePath||path.length<2||[path hasSuffix:@"/"])return nil;
 NSArray *components=[path componentsSeparatedByString:@"/"];if(components.count<2||[components[0]length])return nil;
 for(NSUInteger i=1;i<components.count;i++)if(![components[i]length]||[components[i]isEqual:@"."]||[components[i]isEqual:@".."])return nil;
 char *resolved=realpath(path.fileSystemRepresentation,NULL);if(!resolved)return nil;BOOL exact=[path isEqual:[NSString stringWithUTF8String:resolved]];free(resolved);if(!exact)return nil;
 struct stat named,opened;if(lstat(path.fileSystemRepresentation,&named)||!safeDir(named))return nil;
 int fd=open(path.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(fd<0)return nil;
 if(fstat(fd,&opened)||!safeDir(opened)||!same(named,opened)){close(fd);return nil;}
 _dir=fd;_path=[path copy];_originalDir=opened;if(![self rootUnchanged]){close(_dir);_dir=-1;return nil;}return self;
}
-(BOOL)rootUnchanged{struct stat held,named;return _dir>=0&&!fstat(_dir,&held)&&!lstat(_path.fileSystemRepresentation,&named)&&safeDir(held)&&safeDir(named)&&same(_originalDir,held)&&same(held,named);}
-(void)dealloc{if(_dir>=0)close(_dir);}
// Caller holds the root lock. Nil includes unsafe, partial and missing bytes.
-(NSData *)readName:(const char *)name pending:(const char *)pending{
 if(![self rootUnchanged])return nil;struct stat tmp;if(!fstatat(_dir,pending,&tmp,AT_SYMLINK_NOFOLLOW)||errno!=ENOENT)return nil;
 struct stat named,before,after,current;if(fstatat(_dir,name,&named,AT_SYMLINK_NOFOLLOW)||!safeFile(named))return nil;
 int fd=openat(_dir,name,O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC);if(fd<0)return nil;
 BOOL ok=!fstat(fd,&before)&&safeFile(before)&&same(named,before)&&timesSame(named,before);NSMutableData *data=[NSMutableData data];unsigned char buffer[4096];ssize_t n;
 while(ok&&(n=read(fd,buffer,sizeof(buffer)))!=0){if(n>0){if(data.length+(NSUInteger)n>16384){ok=NO;break;}[data appendBytes:buffer length:(NSUInteger)n];}else if(errno!=EINTR){ok=NO;break;}}
 if(ok)ok=!fstat(fd,&after)&&!fstatat(_dir,name,&current,AT_SYMLINK_NOFOLLOW)&&safeFile(after)&&safeFile(current)&&same(before,after)&&same(after,current)&&timesSame(before,after)&&timesSame(after,current)&&data.length==(NSUInteger)after.st_size&&[self rootUnchanged];
 close(fd);return ok?[data copy]:nil;
}
-(NSData *)readOriginalID:(NSString *)operationID{
 if(!validStopID(operationID))return nil;
 @synchronized(self){if(![self rootUnchanged]||flock(_dir,LOCK_EX|LOCK_NB))return nil;
  NSData *result=nil;@try{
   NSString *name=[@"node-stop-original-" stringByAppendingFormat:@"%@.json",operationID],*pending=[@".node-stop-original-" stringByAppendingFormat:@"%@.pending",operationID];
   struct stat st;BOOL modern=!fstatat(_dir,name.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW);if(!modern&&errno!=ENOENT)return nil;
   struct stat p;if(!fstatat(_dir,pending.fileSystemRepresentation,&p,AT_SYMLINK_NOFOLLOW)||errno!=ENOENT)return nil;
   BOOL hasLegacy=!fstatat(_dir,oldOriginal,&st,AT_SYMLINK_NOFOLLOW);if(!hasLegacy&&errno!=ENOENT)return nil;
   NSData *legacy=hasLegacy?[self readName:oldOriginal pending:oldPending]:nil;NSDictionary *old=QANodeStopReadPending(legacy,QANodeStopRecordDigest(legacy));if(hasLegacy&&!old)return nil;
   result=modern?[self readName:name.fileSystemRepresentation pending:pending.fileSystemRepresentation]:legacy;
   NSDictionary *row=QANodeStopReadPending(result,QANodeStopRecordDigest(result));if(![row[@"operationID"]isEqual:operationID])return nil;
   if(modern&&old&&([old[@"operationID"]isEqual:operationID]||![recordIntent(old)[@"managerId"]isEqual:recordIntent(row)[@"managerId"]]))result=nil;

  }@finally{flock(_dir,LOCK_UN);}return result;
 }
}
// Scan a bounded pinned directory while holding its advisory lock. An unsafe,
// unfinished, malformed or foreign original blocks creation; none is repaired.
-(BOOL)noConflicts:(NSDictionary *)candidate{
 NSDictionary *intent=recordIntent(candidate),*observation=candidate[@"observation"];if(![intent isKindOfClass:NSDictionary.class]||![observation isKindOfClass:NSDictionary.class])return NO;
 int scan=openat(_dir,".",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(scan<0)return NO;DIR *d=fdopendir(scan);if(!d){close(scan);return NO;}
 BOOL ok=YES;NSUInteger count=0;struct dirent *entry;
 while(ok){errno=0;entry=readdir(d);if(!entry){if(errno!=0)ok=NO;break;}if(++count>4096){ok=NO;break;}NSString *name=[NSString stringWithUTF8String:entry->d_name];if(!name){ok=NO;break;}
  if([name isEqual:@"."]||[name isEqual:@".."])continue;
  if([name isEqual:@".node-stop-original.pending"]||[name hasPrefix:@".node-stop-original-"]){ok=NO;break;}
  BOOL legacy=[name isEqual:@"node-stop-original.json"],prefix=[name hasPrefix:@"node-stop-original-"],modern=prefix&&[name hasSuffix:@".json"];if(prefix&&!modern){ok=NO;break;}if(!legacy&&!modern)continue;
  NSString *fileID=modern?[name substringWithRange:NSMakeRange(@"node-stop-original-".length,name.length-@"node-stop-original-".length-@".json".length)]:nil;
  if(modern&&!validStopID(fileID)){ok=NO;break;}
  NSString *pending=modern?[@".node-stop-original-" stringByAppendingFormat:@"%@.pending",fileID]:@".node-stop-original.pending";
  NSData *raw=[self readName:name.fileSystemRepresentation pending:pending.fileSystemRepresentation];NSDictionary *row=QANodeStopReadPending(raw,QANodeStopRecordDigest(raw));NSDictionary *prior=recordIntent(row);
  if(!row||![prior[@"managerId"]isEqual:intent[@"managerId"]]||(modern&&![row[@"operationID"]isEqual:fileID])||[row[@"operationID"]isEqual:candidate[@"operationID"]]||[row[@"observation"][@"runId"]isEqual:observation[@"runId"]])ok=NO;
 }
 closedir(d);return ok&&[self rootUnchanged];
}
// Read-only bounded observation. Directory changes by an outside writer can
// make it incomplete; neither empty nor absent records prove NOT_SENT.
-(NSArray<NSString *> *)observedPendingIDs{
 @synchronized(self){if(![self rootUnchanged]||flock(_dir,LOCK_EX|LOCK_NB))return nil;
  @try{
   struct stat originalDirectory,finalDirectory;if(fstat(_dir,&originalDirectory)||!safeDir(originalDirectory))return nil;
   int scan=openat(_dir,".",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(scan<0)return nil;DIR *d=fdopendir(scan);if(!d){close(scan);return nil;}
   BOOL ok=YES;NSUInteger entries=0;struct dirent *entry;NSMutableDictionary<NSString*,NSData*> *snapshots=[NSMutableDictionary dictionary];NSMutableSet *ids=[NSMutableSet set],*runs=[NSMutableSet set];NSString *manager=nil;
   while(ok){errno=0;entry=readdir(d);if(!entry){if(errno)ok=NO;break;}if(++entries>4096){ok=NO;break;}NSString *name=[NSString stringWithUTF8String:entry->d_name];if(!name){ok=NO;break;}
    if([name isEqual:@"."]||[name isEqual:@".."])continue;
    if([name isEqual:@".node-stop-original.pending"]||[name hasPrefix:@".node-stop-original-"]){ok=NO;break;}
    BOOL legacy=[name isEqual:@"node-stop-original.json"],prefix=[name hasPrefix:@"node-stop-original-"],modern=prefix&&[name hasSuffix:@".json"];if(prefix&&!modern){ok=NO;break;}if(!legacy&&!modern)continue;
    if(snapshots.count>=64){ok=NO;break;}NSString *fileID=modern?[name substringWithRange:NSMakeRange(@"node-stop-original-".length,name.length-@"node-stop-original-".length-@".json".length)]:nil;if(modern&&!validStopID(fileID)){ok=NO;break;}
    NSString *pending=modern?[@".node-stop-original-" stringByAppendingFormat:@"%@.pending",fileID]:@".node-stop-original.pending";
    NSData *raw=[self readName:name.fileSystemRepresentation pending:pending.fileSystemRepresentation];NSDictionary *row=QANodeStopReadPending(raw,QANodeStopRecordDigest(raw));NSDictionary *intent=recordIntent(row);NSString *identity=row[@"operationID"],*run=row[@"observation"][@"runId"],*owner=intent[@"managerId"];
    if(!row||!validStopID(identity)||(modern&&![identity isEqual:fileID])||[ids containsObject:identity]||[runs containsObject:run]||(manager&&![manager isEqual:owner])){ok=NO;break;}
    manager=owner;[ids addObject:identity];[runs addObject:run];snapshots[name]=raw;
   }
   closedir(d);if(!ok||![self rootUnchanged])return nil;
   for(NSString *name in snapshots){NSString *fileID=[name isEqual:@"node-stop-original.json"]?nil:[name substringWithRange:NSMakeRange(@"node-stop-original-".length,name.length-@"node-stop-original-".length-@".json".length)];NSString *pending=fileID?[@".node-stop-original-" stringByAppendingFormat:@"%@.pending",fileID]:@".node-stop-original.pending";if(![[self readName:name.fileSystemRepresentation pending:pending.fileSystemRepresentation]isEqual:snapshots[name]])return nil;}
   if(fstat(_dir,&finalDirectory)||!same(originalDirectory,finalDirectory)||!timesSame(originalDirectory,finalDirectory)||![self rootUnchanged])return nil;
   return [[ids allObjects]sortedArrayUsingSelector:@selector(compare:)];
  }@finally{flock(_dir,LOCK_UN);}
 }
}
-(BOOL)createOriginal:(NSData *)record{
 if(![record isKindOfClass:NSData.class]||!record.length||record.length>16384)return NO;record=[record copy];
 NSDictionary *candidate=QANodeStopReadPending(record,QANodeStopRecordDigest(record));NSString *identifier=candidate[@"operationID"];if(!validStopID(identifier))return NO;
 @synchronized(self){if(![self rootUnchanged]||flock(_dir,LOCK_EX|LOCK_NB))return NO;BOOL ok=NO;
  @try{
   if(![self noConflicts:candidate])return NO;
   NSString *name=[@"node-stop-original-" stringByAppendingFormat:@"%@.json",identifier],*pending=[@".node-stop-original-" stringByAppendingFormat:@"%@.pending",identifier];
   struct stat existing;if(!fstatat(_dir,name.fileSystemRepresentation,&existing,AT_SYMLINK_NOFOLLOW)||errno!=ENOENT)return NO;
   int fd=openat(_dir,pending.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);if(fd<0)return NO;
   struct stat created,named;ok=!fstat(fd,&created)&&S_ISREG(created.st_mode)&&created.st_uid==geteuid()&&(created.st_mode&07777)==0600&&created.st_nlink==1;
   const unsigned char *p=record.bytes;NSUInteger remaining=record.length;while(ok&&remaining){ssize_t n=write(fd,p,remaining);if(n>0){p+=n;remaining-=(NSUInteger)n;}else if(n<0&&errno==EINTR)continue;else ok=NO;}
   if(ok)ok=!fsync(fd)&&!fcntl(fd,F_FULLFSYNC)&&[self rootUnchanged];
   if(ok)ok=!fstat(fd,&created)&&safeFile(created)&&created.st_size==(off_t)record.length&&!fstatat(_dir,pending.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW)&&same(created,named)&&timesSame(created,named);
   if(ok)ok=!linkat(_dir,pending.fileSystemRepresentation,_dir,name.fileSystemRepresentation,0);
   if(ok){struct stat final,stage;ok=[self rootUnchanged]&&!fstatat(_dir,name.fileSystemRepresentation,&final,AT_SYMLINK_NOFOLLOW)&&!fstatat(_dir,pending.fileSystemRepresentation,&stage,AT_SYMLINK_NOFOLLOW)&&same(created,final)&&same(final,stage)&&final.st_nlink==2&&stage.st_nlink==2;}
   if(ok)ok=!unlinkat(_dir,pending.fileSystemRepresentation,0);if(ok)ok=!fsync(_dir)&&[self rootUnchanged];close(fd);
  }@finally{flock(_dir,LOCK_UN);}return ok;
 }
}
@end
