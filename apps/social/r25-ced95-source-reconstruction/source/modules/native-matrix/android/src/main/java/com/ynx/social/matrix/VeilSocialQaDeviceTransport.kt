package com.ynx.social.matrix

import okhttp3.CertificatePinner
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.TlsVersion
import java.net.Proxy

/** The signed QA device transport has its own explicit port. The private TCP
 * relay carries TLS bytes only. No login path rewriting or trust override. */
internal object VeilSocialQaDeviceTransport {
    const val AUTHORITY = VeilSocialQaLoginTransport.HOST + ":" + VeilSocialQaLoginTransport.RELAY_PORT

    fun configure(builder: OkHttpClient.Builder): OkHttpClient.Builder = builder
        .proxy(Proxy.NO_PROXY)
        .dns(VeilSocialQaLoginTransport.privateDns)
        .connectionSpecs(listOf(ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
            .tlsVersions(TlsVersion.TLS_1_3).build()))
        .certificatePinner(CertificatePinner.Builder()
            .add(VeilSocialQaLoginTransport.HOST, VeilSocialQaLoginTransport.PIN).build())
}
