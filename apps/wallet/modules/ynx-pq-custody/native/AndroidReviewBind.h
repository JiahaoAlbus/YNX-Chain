#pragma once
#include <jni.h>
#include <cstdint>
#include <string>
namespace ynx::mobilepq::review {
bool bindAndroid(JNIEnv*)noexcept;
// Holds the exact private Android confirmation child. Nonnull partial adopted
// before entering UI; close requires a real dismissal/result witness.
struct Child {
 jobject held=nullptr;
 Child()=default;
 Child(const Child&)=delete;
 Child& operator=(const Child&)=delete;
 int32_t confirm(const std::string& prompt,const std::string& pin,const std::string& binding,
                 uint32_t protection,uint32_t timeout)noexcept;
 bool current()const noexcept;
 bool close()noexcept;
};
}
