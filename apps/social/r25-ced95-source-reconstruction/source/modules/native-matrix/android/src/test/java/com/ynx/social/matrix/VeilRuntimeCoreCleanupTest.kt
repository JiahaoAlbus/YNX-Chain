package com.ynx.social.matrix

/** Actual normal coordinator cleanup, PUBLIC child/parent owner seams only. */
internal object VeilRuntimeCoreCleanupTest {
    fun run(factory: (() -> Int?, () -> Int?, () -> Unit) -> VeilCryptoEngineOwner.FirstDeviceIntent) {
        var passed=0
        fun scenario(name:String, body:(VeilSocialLoginCoordinator,MutableList<String>)->Unit){
            val client=VeilSocialLoginClient(VeilSocialLoginProfile.M1_QA)
            val browser=object:VeilLoginBrowserAccess {
                override fun reserve(activity:android.app.Activity?, callback:(()->Pair<VeilSocialLoginClient.BrowserHandoff,String>?)->Unit)=false
                override fun open(activity:android.app.Activity?, handoff:VeilSocialLoginClient.BrowserHandoff)=false
                override fun retire() {}
            }
            val coordinator=VeilSocialLoginCoordinator.publicFixture(client,browser)
            val log=mutableListOf<String>()
            try {body(coordinator,log);passed++;println("PASS $name")}
            finally {client.close()}
        }
        fun close(c:VeilSocialLoginCoordinator,o:VeilCryptoEngineOwner.FirstDeviceIntent,parent:Boolean):Throwable? =
            VeilSocialLoginCoordinator::class.java.getDeclaredMethod("closeSourceChildrenThenCore",VeilCryptoEngineOwner.FirstDeviceIntent::class.java,Boolean::class.javaPrimitiveType).apply{isAccessible=true}.invoke(c,o,parent) as Throwable?
        fun cancel(c:VeilSocialLoginCoordinator,o:VeilCryptoEngineOwner.FirstDeviceIntent){
            VeilSocialLoginCoordinator::class.java.getDeclaredMethod("cancelSourceOriginal",VeilCryptoEngineOwner.FirstDeviceIntent::class.java).apply{isAccessible=true}.invoke(c,o)
        }
        scenario("actual_child_drain_then_parent") {c,log->
            val o=factory({log.add("child");44},{log.add("parent");0},{log.add("freeze")})
            check(close(c,o,true)==null&&log==listOf("child","parent"))
        }
        scenario("committed_core_parent_retained") {c,log->
            val o=factory({log.add("child");44},{error("parent must remain retained")},{})
            check(close(c,o,false)==null&&log==listOf("child"))
        }
        for(code in listOf(6,8,16))scenario("child_${code}_debt_blocks_parent") {c,log->
            val o=factory({log.add("child");code},{error("undrained parent close")},{})
            check(close(c,o,true)!=null&&log==listOf("child"))
        }
        scenario("child_throwable_retains_first_and_blocks_parent") {c,log->
            val first=IllegalStateException("PUBLIC_CHILD_FAILURE")
            val o=factory({log.add("child");throw first},{error("undrained parent close")},{})
            check(close(c,o,true)===first&&log==listOf("child"))
        }
        for(code in listOf(6,8))scenario("parent_${code}_debt_after_child_drain") {c,log->
            val o=factory({log.add("child");44},{log.add("parent");code},{})
            check(close(c,o,true)!=null&&log==listOf("child","parent"))
        }
        scenario("cancel_freezes_child_parent_once") {c,log->
            val o=factory({log.add("child");44},{log.add("parent");0},{log.add("freeze")})
            cancel(c,o);cancel(c,o)
            check(log==listOf("freeze","child","parent"))
        }
        scenario("cancel_failure_keeps_first_with_cleanup_failure_suppressed") {c,log->
            val first=IllegalStateException("PUBLIC_CANCEL_FAILURE");val later=IllegalStateException("PUBLIC_PARENT_FAILURE")
            val o=factory({log.add("child");44},{log.add("parent");throw later},{log.add("freeze");throw first})
            cancel(c,o)
            val retained=VeilSocialLoginCoordinator::class.java.getDeclaredField("sourceCancellationFailure").apply{isAccessible=true}.get(c)
            check(retained===first&&first.suppressed.single()===later&&log==listOf("freeze","child","parent"))
        }
        scenario("normal_login_close_defers_native_product_to_owner") {c,log->
            val o=factory({log.add("child");44},{log.add("parent");0},{log.add("freeze")})
            VeilCryptoEngineOwner.FirstDeviceIntent::class.java.getDeclaredField("productOwnsFinalClose").apply{isAccessible=true}.setBoolean(o,true)
            VeilSocialLoginCoordinator::class.java.getDeclaredMethod("retireSourceForLoginClose",VeilCryptoEngineOwner.FirstDeviceIntent::class.java).apply{isAccessible=true}.invoke(c,o)
            check(log.isEmpty())
        }
        scenario("normal_login_close_incomplete_keeps_original_cancel_order") {c,log->
            val o=factory({log.add("child");44},{log.add("parent");0},{log.add("freeze")})
            VeilSocialLoginCoordinator::class.java.getDeclaredMethod("retireSourceForLoginClose",VeilCryptoEngineOwner.FirstDeviceIntent::class.java).apply{isAccessible=true}.invoke(c,o)
            check(log==listOf("freeze","child","parent"))
        }
        println("PUBLIC actual coordinator child-first controls: $passed passed; no Native or Root")
    }
}
