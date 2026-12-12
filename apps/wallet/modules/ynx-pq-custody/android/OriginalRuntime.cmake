# Android arm64 Core 760a30fcb. The header pin is separate from the exact
# c-shared artifact pin. Neither pin establishes Auth or device registration.
function(ynx_check_core_runtime runtime)
 if(NOT ANDROID_ABI STREQUAL "arm64-v8a")
  message(FATAL_ERROR "Original V2 shared runtime requires arm64-v8a")
 endif()
 get_filename_component(filename "${runtime}" NAME)
 if(NOT IS_ABSOLUTE "${runtime}" OR NOT EXISTS "${runtime}" OR IS_DIRECTORY "${runtime}"
    OR IS_SYMLINK "${runtime}" OR NOT filename STREQUAL "libynx_artifact_release.so")
  message(FATAL_ERROR "Expected the original absolute Android Core shared library path")
 endif()
 file(SHA256 "${runtime}" digest)
 if(NOT digest STREQUAL "d9c1910bd22dde95bae01dc6e876f8831350027fc0027a050c0c0ed49ac08034")
  message(FATAL_ERROR "Unexpected Android arm64 Core V2 runtime digest")
 endif()
endfunction()

function(ynx_check_split_auth_archive archive)
 if(NOT IS_ABSOLUTE "${archive}" OR NOT EXISTS "${archive}" OR IS_DIRECTORY "${archive}"
    OR IS_SYMLINK "${archive}")
  message(FATAL_ERROR "Expected the qualified original Auth static archive")
 endif()
 file(READ "${archive}" magic LIMIT 8 HEX)
 if(NOT magic STREQUAL "213c617263683e0a")
  message(FATAL_ERROR "Expected a self-contained C++ Auth archive")
 endif()
 execute_process(COMMAND "${CMAKE_NM}" -C --defined-only "${archive}"
                 OUTPUT_VARIABLE symbols RESULT_VARIABLE rc ERROR_VARIABLE errors)
 if(NOT rc EQUAL 0 OR errors)
  message(FATAL_ERROR "Unable to inspect the original Android Auth archive")
 endif()
 ynx_check_split_auth_symbols("${symbols}")
endfunction()

function(ynx_check_split_auth_symbols symbols)
 # Never select an alternative signer or link the same Go runtime twice.
 if(symbols MATCHES "YNXTransactionBatch|YNXAuthSourceStatementVerify|_cgo_|runtime[.]main|ynx_auth_pq_native_transaction_once_v1")
  message(FATAL_ERROR "The Auth archive already contains a transaction provider or Go runtime")
 endif()
 foreach(symbol IN ITEMS "ynx_auth_mobile_pq_capture_v1" "ynx_mobile_pq_selected_original_claim_review_v1"
                         "ynx_mobile_pq_selected_original_claim_submit_review_v1"
                         "ynx::mobilepq::original::transactionOriginal")
  string(REGEX MATCHALL " T ${symbol}[(\n]" hits "${symbols}")
  list(LENGTH hits count)
  if(NOT count EQUAL 1)
   message(FATAL_ERROR "Expected one original Android Auth implementation of ${symbol}")
  endif()
 endforeach()
endfunction()
