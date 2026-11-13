// Pure native picker boundary helpers. No caller-supplied path is an admission.
#import <Foundation/Foundation.h>
#import <sys/stat.h>
#import <stdlib.h>
#import <errno.h>
static BOOL YNXNativePickerPayload(id body) {
    return [body isKindOfClass:NSDictionary.class]&&[body count]==3&&[body[@"action"] isEqual:@"pick-file"]&&[body[@"requestId"] isKindOfClass:NSString.class]&&[[NSUUID alloc]initWithUUIDString:body[@"requestId"]]&&[@[@"file",@"folder",@"workspace",@"any"] containsObject:body[@"kind"]];
}
static BOOL YNXNativeSavePickerPayload(id body) {
    if(![body isKindOfClass:NSDictionary.class]||([body count]!=4&&[body count]!=5)||![body[@"action"] isEqual:@"pick-file"]||![body[@"kind"] isEqual:@"save"]||![body[@"requestId"] isKindOfClass:NSString.class]||![[NSUUID alloc]initWithUUIDString:body[@"requestId"]])return NO;
    id directory=body[@"directoryUri"];
    if([body count]!=(directory?5:4)||
       (directory&&(![directory isKindOfClass:NSString.class]||![directory length]||[directory lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>16384)))return NO;
    NSString *name=body[@"name"];
    return [name isKindOfClass:NSString.class]&&name.length>0&&[name lengthOfBytesUsingEncoding:NSUTF8StringEncoding]<=255&&![name isEqual:@"."]&&![name isEqual:@".."]&&[name rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/\\"]].location==NSNotFound&&[name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location==NSNotFound;
}
static NSString *YNXNativePickedPath(NSURL *url) {
    if(![url isKindOfClass:NSURL.class]||!url.isFileURL||!url.path.isAbsolutePath)return nil;
    char *resolved=realpath(url.path.fileSystemRepresentation,NULL);if(!resolved)return nil;
    NSString *path=[NSString stringWithUTF8String:resolved];free(resolved);struct stat st;
    return lstat(path.fileSystemRepresentation,&st)==0&&(S_ISREG(st.st_mode)||S_ISDIR(st.st_mode))?path:nil;
}
static BOOL YNXNativePathInside(NSString *path,NSString *root) {
    return path&&root&&([path isEqual:root]||[path hasPrefix:[root stringByAppendingString:@"/"]]);
}
// The Explorer hint can place the panel, but cannot admit a project or
// authorize a destination. Verify it against the already admitted root.
static NSString *YNXNativeSaveDirectory(id hint,NSString *root) {
    if(!hint)return root;
    if(![hint isKindOfClass:NSString.class])return nil;
    NSURLComponents *components=[NSURLComponents componentsWithString:hint];
    if(![components.scheme isEqual:@"file"]||components.host.length||components.user||components.password||components.port||components.query||components.fragment)return nil;
    NSURL *url=components.URL;
    NSString *path=url.path;
    if(!path.isAbsolutePath||[path rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound||
       !YNXNativePathInside(path,root))return nil;
    NSString *canonical=YNXNativePickedPath(url);struct stat st;
    if(![canonical isEqual:path]||lstat(canonical.fileSystemRepresentation,&st)!=0||!S_ISDIR(st.st_mode))return nil;
    return canonical;
}
static NSString *YNXNativeSavePath(NSURL *url,NSString *root) {
    if(![url isKindOfClass:NSURL.class]||!url.isFileURL||!url.path.isAbsolutePath)return nil;
    NSString *parent=YNXNativePickedPath(url.URLByDeletingLastPathComponent);struct stat st;
    if(!YNXNativePathInside(parent,root)||lstat(parent.fileSystemRepresentation,&st)!=0||!S_ISDIR(st.st_mode))return nil;
    NSString *name=url.lastPathComponent;if(!name.length||[name isEqual:@"."]||[name isEqual:@".."])return nil;
    NSString *path=[parent stringByAppendingPathComponent:name];
    if(lstat(path.fileSystemRepresentation,&st)==0)return S_ISREG(st.st_mode)?path:nil;
    return errno==ENOENT?path:nil;
}
static NSString *YNXNativeInitialFile(id input,NSString *root,id selection) {
    if(![selection isEqual:@"native-panel"]||![input isKindOfClass:NSString.class]||![input isAbsolutePath])return nil;
    NSString *canonical=YNXNativePickedPath([NSURL fileURLWithPath:input]);struct stat st;
    return canonical&&[canonical isEqual:input]&&[canonical.stringByDeletingLastPathComponent isEqual:root]&&lstat(canonical.fileSystemRepresentation,&st)==0&&S_ISREG(st.st_mode)?canonical:nil;
}
