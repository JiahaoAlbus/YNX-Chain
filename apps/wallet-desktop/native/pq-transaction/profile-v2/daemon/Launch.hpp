#pragma once
#include "Runtime.hpp"
#include <grp.h>
#include <pwd.h>
#include <membership.h>

namespace ynx::wallet::profile::daemon {
inline constexpr char plistName[]="com.ynxweb4.wallet.isolated.profile-v2.plist";
inline constexpr size_t launchFieldCount=15;
inline bool simpleName(const string& value){
  return !value.empty()&&value.size()<=255&&value.front()!='-'&&
    std::all_of(value.begin(),value.end(),[](char c){return b64digit(c)>=0||c=='.';})&&
    value!="."&&value!="..";
}
struct FilePin {
  uint64_t device,inode,birthSec,birthNsec;
  explicit FilePin(const Fields& f,size_t i):
    device(decimal(f.at(i))),inode(decimal(f.at(i+1))),birthSec(decimal(f.at(i+2),INT64_MAX)),
    birthNsec(f.at(i+3)=="0"?0:decimal(f.at(i+3),999999999)){}
  void match(const Node& node,uid_t uid,bool database)const{
    require(uid&&node.st_uid==uid&&node.st_nlink>0&&
      (database?(S_ISREG(node.st_mode)&&node.st_nlink==1&&(node.st_mode&07777)==0600&&node.st_size>0):
       (S_ISDIR(node.st_mode)&&(node.st_mode&07777)==0700)),identity);
    require(uint64_t(node.st_dev)==device&&uint64_t(node.st_ino)==inode&&
      uint64_t(node.st_birthtimespec.tv_sec)==birthSec&&uint64_t(node.st_birthtimespec.tv_nsec)==birthNsec,changed);
  }
};
struct LaunchPlan {
  Fields inputs;
  uid_t walletUID,serviceUID;
  gid_t gid;
  FilePin directory,database;
  static Fields checked(Fields fields){
    require(fields.size()==launchFieldCount,argument);
    for(size_t i=3;i<=6;i++)require(digits(fields[i],64)&&fields[i]!=string(64,'0'),argument);
    return fields;
  }
  explicit LaunchPlan(Fields fields):inputs(checked(std::move(fields))),
    walletUID(uid_t(decimal(inputs[0],INT32_MAX))),serviceUID(uid_t(decimal(inputs[1],INT32_MAX))),
    gid(gid_t(decimal(inputs[2],INT32_MAX))),directory(inputs,7),database(inputs,11){
    require(walletUID!=serviceUID&&directory.device==database.device&&directory.inode!=database.inode,identity);
  }
  string xml(const string& user,const string& group)const{
    require(simpleName(user)&&simpleName(group),identity);
    string text="<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
       "<plist version=\"1.0\">\n<dict>\n";
    const auto element=[](const string& value){return "<string>"+value+"</string>\n";};
    text+="<key>Label</key>"+element(serviceIdentifier);
    text+="<key>ProgramArguments</key><array>\n"+element(daemonPath)+element("--serve");
    for(const auto& value:inputs)text+=element(value);
    text+="</array>\n<key>UserName</key>"+element(user)+"<key>GroupName</key>"+element(group);
    text+="<key>InitGroups</key><false/>\n<key>WorkingDirectory</key><string>/</string>\n"
      "<key>Umask</key><integer>63</integer>\n<key>RunAtLoad</key><true/>\n"
      "<key>KeepAlive</key><false/>\n<key>ExitTimeOut</key><integer>40</integer>\n"
      "<key>ProcessType</key><string>Background</string>\n</dict>\n</plist>\n";
    return text;
  }
  string reviewedXML()const{
    auto lookup=getpwuid(serviceUID);
    require(lookup&&lookup->pw_name&&lookup->pw_uid==serviceUID,identity);
    const string user=lookup->pw_name;
    auto byName=getpwnam(user.c_str());
    require(byName&&byName->pw_uid==serviceUID,identity);
    auto group=getgrgid(gid);
    require(group&&group->gr_name&&group->gr_gid==gid,identity);
    const string name=group->gr_name;
    auto byGroup=getgrnam(name.c_str());
    require(byGroup&&byGroup->gr_gid==gid,identity);
    auto client=getpwuid(walletUID);
    require(client&&client->pw_uid==walletUID,identity);
    uuid_t account{},traverse{};
    int member=0;
    require(mbr_uid_to_uuid(walletUID,account)==0&&mbr_gid_to_uuid(gid,traverse)==0&&
      mbr_check_membership(account,traverse,&member)==0&&member==1,identity);
    return xml(user,name);
  }
};

// Read names and metadata only for the service-owned state. In particular,
// never open SQLite or its journal in this process. The service owns its DB,
// realm, irreversible history witness and transaction lifetime.
struct LaunchBinding {
  LaunchPlan plan;
  FD library,launch,plist,service,user,selection;
  Node libraryID{},launchID{},plistID{},serviceID{},selectionID{};
  LaunchBinding(Runtime& runtime,Registration& admission,const LaunchPlan& approved):plan(approved),
    library(child(AT_FDCWD,"/Library",true)),launch(child(library.get(),"LaunchDaemons",true)),
    plist(child(launch.get(),plistName,false)),service(child(runtime.root.get(),"service",true)),
    user(child(service.get(),plan.inputs[0],true)),selection(child(admission.dir.get(),"selection.json",false)){
    require(getuid()==plan.serviceUID&&getgid()==plan.gid&&admission.client==plan.walletUID&&
      admission.row.serviceUID==plan.serviceUID&&admission.row.digest==plan.inputs[5],identity);
    libraryID=held(library.get());launchID=held(launch.get());plistID=held(plist.get());
    serviceID=held(service.get());selectionID=held(selection.get());
    require(safeRoot(libraryID)&&safeRoot(launchID)&&launchID.st_gid==0,identity);
    immutableFile(plistID,0644);immutableFile(selectionID,0444);
    require(serviceID.st_uid==plan.serviceUID&&serviceID.st_gid==plan.gid&&
      (serviceID.st_mode&07777)==0710&&local(service.get())&&local(user.get()),identity);
    require(readExact(plist.get(),size_t(plistID.st_size))==plan.reviewedXML(),identity);
    require(selectionID.st_size>0&&selectionID.st_size<=8*1024*1024&&
      fileHash(runtime.daemon.get(),runtime.binary)==plan.inputs[3]&&
      fileHash(runtime.manifest.get(),runtime.table)==plan.inputs[4]&&
      fileHash(selection.get(),selectionID)==plan.inputs[6],identity);
    check(runtime,admission);
  }
  void check(Runtime& runtime,const Registration& admission)const{
    require(getuid()==plan.serviceUID&&geteuid()==getuid()&&getgid()==plan.gid&&getegid()==getgid()&&
      admission.client==plan.walletUID&&admission.row.digest==plan.inputs[5],identity);
    require(same(libraryID,named(AT_FDCWD,"/Library"))&&same(launchID,named(library.get(),"LaunchDaemons"))&&
      unmodified(plistID,named(launch.get(),plistName))&&unmodified(plistID,held(plist.get()))&&
      unmodified(selectionID,named(admission.dir.get(),"selection.json"))&&unmodified(selectionID,held(selection.get()))&&
      same(serviceID,named(runtime.root.get(),"service"))&&same(serviceID,held(service.get())),changed);
    const auto original=named(admission.dir.get(),"original");
    require(S_ISDIR(original.st_mode)&&original.st_uid==plan.walletUID&&(original.st_mode&07777)==0700&&
      uint64_t(original.st_dev)==admission.row.device&&uint64_t(original.st_ino)==admission.row.inode,identity);
    noACL(service.get());noACL(user.get());
    const auto directory=held(user.get());
    plan.directory.match(directory,plan.serviceUID,false);
    require(same(directory,named(service.get(),plan.inputs[0])),changed);
    const auto file=named(user.get(),"original.sqlite");
    plan.database.match(file,plan.serviceUID,true);
    auto path=string(servicePath)+"/"+plan.inputs[0]+"/original.sqlite";
    noACL(path.c_str());
    require(same(file,named(user.get(),"original.sqlite"))&&same(directory,named(service.get(),plan.inputs[0])),changed);
  }
};
}
