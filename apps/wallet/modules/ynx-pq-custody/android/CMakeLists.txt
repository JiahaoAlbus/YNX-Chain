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
# Reproducible link record for split custody. Ask the actual linker for its
# resolved inputs. The APK contains neither the link map nor the original
# object archive. Keep these files private on the original build host.
if(DEFINED YNX_WALLET_LINK_RECORD)
 string(LENGTH "${YNX_WALLET_LINK_RECORD}" record_length)
 if(NOT YNX_AUTH_MOBILE_CORE_RUNTIME OR NOT record_length EQUAL 24 OR NOT YNX_WALLET_LINK_RECORD MATCHES "^[0-9a-f]+$")
  message(FATAL_ERROR "Invalid custody link request")
 endif()
 set(ynx_receipt_dir "${CMAKE_CURRENT_SOURCE_DIR}/build/custody-link/${YNX_WALLET_LINK_RECORD}")
 if("${ynx_receipt_dir}" MATCHES "[,;]")
  message(FATAL_ERROR "Unsafe custody link output directory")
 endif()
 # Only on an actual relink. Refuse to replace a previous attempt, including
 # a failed one. No generated files in the SDK source or public APK.
 add_custom_command(TARGET ynx_pq_custody PRE_LINK
   COMMAND "${CMAKE_COMMAND}" "-DRECORD=${YNX_WALLET_LINK_RECORD}"
     -P "${CMAKE_CURRENT_SOURCE_DIR}/BeginCustodyLink.cmake" VERBATIM)
 add_custom_command(TARGET ynx_pq_custody POST_BUILD
   COMMAND "${CMAKE_COMMAND}" -E copy "$<TARGET_FILE:ynx_pq_custody>" "${ynx_receipt_dir}/libynx_pq_custody.so"
   VERBATIM)
 target_link_options(ynx_pq_custody PRIVATE
   "-Wl,-Map=${ynx_receipt_dir}/custody.map"
   "-Wl,--reproduce=${ynx_receipt_dir}/custody.tar")
endif()
