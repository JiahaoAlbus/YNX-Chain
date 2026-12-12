cmake_minimum_required(VERSION 3.22)
project(ynx_pq_custody LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
find_package(ReactAndroid REQUIRED CONFIG)
find_package(fbjni REQUIRED CONFIG)
# The original Auth archive is mandatory for both link layouts.
if(NOT YNX_AUTH_MOBILE_ARCHIVE OR NOT EXISTS "${YNX_AUTH_MOBILE_ARCHIVE}")
 message(FATAL_ERROR "Original matching Android Auth custody/mobile producer archive not supplied")
endif()
add_library(ynx_auth_mobile STATIC IMPORTED)
set_target_properties(ynx_auth_mobile PROPERTIES IMPORTED_LOCATION "${YNX_AUTH_MOBILE_ARCHIVE}")
if(YNX_AUTH_MOBILE_CORE_RUNTIME)
 # Android arm64 Go has c-shared but no c-archive producer. The Auth owner
 # supplies the same qualified C++ cohort, without its own bundled runtime.
 include("${CMAKE_CURRENT_SOURCE_DIR}/OriginalRuntime.cmake")
 ynx_check_core_runtime("${YNX_AUTH_MOBILE_CORE_RUNTIME}")
 ynx_check_split_auth_archive("${YNX_AUTH_MOBILE_ARCHIVE}")
 set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
   "${YNX_AUTH_MOBILE_ARCHIVE}" "${YNX_AUTH_MOBILE_CORE_RUNTIME}")
 add_library(ynx_mobile_original_core SHARED IMPORTED)
 set_target_properties(ynx_mobile_original_core PROPERTIES
   IMPORTED_LOCATION "${YNX_AUTH_MOBILE_CORE_RUNTIME}"
   IMPORTED_SONAME "libynx_artifact_release.so")
 target_link_libraries(ynx_auth_mobile INTERFACE ynx_mobile_original_core)
endif()
add_library(ynx_pq_custody SHARED src/main/cpp/JNI.cpp src/main/cpp/OS43Android.cpp src/main/cpp/SelectedAppDirectoryAndroid.cpp src/main/cpp/NativeAccountPickerAndroid.cpp src/main/cpp/AndroidReview.cpp src/main/cpp/AndroidGateway.cpp
 src/main/cpp/auth-ordinary/NativeBackupFormat.cpp
 src/main/cpp/auth-ordinary/NativeOrdinary.cpp
 src/main/cpp/auth-ordinary/AndroidOrdinaryCrypto.cpp
 ../native/MobileSecure43.cpp ../native/Wrapped43Record.cpp ../native/SelectedDirectoryInventory.cpp ../native/SelectedAppDirectory.cpp
 ../native/CustodySession.cpp ../native/SerialCustodyWorker.cpp ../native/CustodyJSI.cpp ../native/NativeAccountPicker.cpp)
target_include_directories(ynx_pq_custody PRIVATE ../native)
target_link_libraries(ynx_pq_custody PRIVATE ReactAndroid::jsi ReactAndroid::reactnative fbjni::fbjni ynx_auth_mobile log)
target_link_options(ynx_pq_custody PRIVATE -Wl,--no-undefined -Wl,-z,max-page-size=16384)
