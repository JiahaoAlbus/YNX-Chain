"""Isolated mutations of public package metadata. No APK is written or signed."""
import io
import struct
import unittest
from inspect_scope import (ASSETS, BUILDS, DEX_EDGES, LIBS, PRODUCTS, RISK,
                           arrays, check_names, dex_scope, js_scope, literal_strings,
                           manifest_scope, no_route)


def manifest():
    return f'''  E: manifest (line=2)
    A: package="com.ynxweb4.wallet"
    A: android:versionCode(0x1)=(type 0x10)0x44
    A: android:versionName(0x2)="{BUILDS[68][0]}"
    E: queries (line=3)
      E: intent (line=4)
        E: action (line=5)
          A: android:name(0x1)="android.intent.action.VIEW"
        E: data (line=6)
          A: android:scheme(0x1)="https"
    E: application (line=7)
      A: android:name(0x1)="com.ynxweb4.wallet.MainApplication"
      A: android:allowBackup(0x1)=(type 0x12)0x0
      A: android:usesCleartextTraffic(0x1)=(type 0x12)0x0
      E: activity (line=8)
        A: android:name(0x1)="com.ynxweb4.wallet.MainActivity"
        A: android:exported(0x1)=(type 0x12)0xffffffff
      E: activity-alias (line=9)
        A: android:name(0x1)="com.ynxweb4.wallet.CustodyLabLauncher"
        A: android:exported(0x1)=(type 0x12)0xffffffff
        A: android:targetActivity(0x1)="com.ynxweb4.wallet.MainActivity"
        E: intent-filter (line=10)
          E: action (line=11)
            A: android:name(0x1)="android.intent.action.MAIN"
          E: category (line=12)
            A: android:name(0x1)="android.intent.category.LAUNCHER"
      E: meta-data (line=13)
        A: android:name(0x1)="expo.modules.updates.ENABLED"
        A: android:value(0x1)=(type 0x12)0x0
'''


class Scope(unittest.TestCase):
    def test_launcher_queries_do_not_register_inbound_links(self):
        text = manifest()
        self.assertEqual(manifest_scope(text)[0], 68)
        self.assertEqual(manifest_scope(text.replace('0x44','0x45').replace(BUILDS[68][0],BUILDS[69][0]))[0], 69)
        for code in (70, 71, 72, 73, 74, 75, 76, 77, 78, 79):
            current = text.replace('0x44',hex(code)).replace(BUILDS[68][0],BUILDS[code][0])
            self.assertEqual(manifest_scope(current)[0], code)
            with self.assertRaises(ValueError):
                manifest_scope(current.replace(BUILDS[code][0], BUILDS[code-2][0]))
        for mutated in (text.replace('0x44','0x45'), text.replace('.MAIN"', '.VIEW"'),
                        text.replace('MainActivity"\n        E:', 'OtherActivity"\n        E:'),
                        text.replace('value(0x1)=(type 0x12)0x0','value(0x1)=(type 0x12)0xffffffff'),
                        text + '      E: receiver (line=14)\n        A: android:name(0x1)="AddedReceiver"\n',
                        text + '      E: service (line=15)\n        A: android:name(0x1)="CrossChainWorker"\n',
                        text + '        E: data (line=16)\n          A: android:scheme(0x1)="ynxwallet"\n'):
            with self.assertRaises(ValueError):
                manifest_scope(mutated)

    def test_assets_require_single_bundle_without_sidecars(self):
        names = list(ASSETS | LIBS) + ['classes.dex','classes2.dex']
        self.assertEqual(len(check_names(names)), 2)
        for name in ('assets/index.android.bundle','res/raw/addon.wasm','extra/classes.dex',
                     'assets/observer.dat','lib/arm64-v8a/libother.so','META-INF/cross-chain/config.json',
                     'assets/../index.android.bundle','classes4.dex'):
            with self.assertRaises(ValueError):
                check_names(names+[name])

    def test_actions_and_shared_names(self):
        for value in ('ReactNativeBridge', 'readOriginalReceipt', 'WalletConnect', 'EVM', 'chainId',
                      '45CCtPIQ', 'api-wallet', 'UNKNOWN', 'Lcom/ynxweb4/wallet/OriginalLookup;'):
            no_route(value, 'shared')
        for value in ('ynxwallet://cross-chain/start','ynx://bridge', 'CCTPService',
                      'CrossChainSend', 'prepareBridge', 'bridge-route', '跨链转账'):
            with self.assertRaises(ValueError):
                no_route(value, 'test')

    def test_actual_dex_edges_and_dynamic_loader(self):
        data = b"Opened 'a.apk:classes.dex', DEX version '037'\n"
        for cls, edges in DEX_EDGES.items():
            data += b"  Class descriptor  : '" + cls + b"'\n"
            for edge in edges:
                opcode = b'const-string' if edge.startswith(b'"') else b'invoke-static'
                data += b'  00: '+opcode+b' '+edge+b'\n'
        self.assertGreater(dex_scope(io.BytesIO(data), ['classes.dex']), 0)
        for item in (data.replace(b'registerCustody:',b'other:'), data.replace(b'index.android.bundle',b'missing.bundle'),
                     data+b'  01: new-instance Ldalvik/system/DexClassLoader;\n'):
            with self.assertRaises(ValueError):
                dex_scope(io.BytesIO(item), ['classes.dex'])

    def test_hermes_literal_uses_are_typed_and_confined(self):
        ids = {word:idx+300 for idx,word in enumerate(PRODUCTS+RISK)}
        def encode(words):
            return b''.join(struct.pack('<H',ids[w]) for w in words)
        risk = b'\xd0\x10'+encode(PRODUCTS[:11]+RISK+PRODUCTS[11:])
        buf = risk+b'\x5e'+encode(PRODUCTS)
        offsets = arrays(ids,buf)
        self.assertEqual(list(literal_strings(b'\x71'+struct.pack('<I',ids[RISK[0]]),0,1)),[])
        with self.assertRaises(ValueError):
            arrays(ids,buf.replace(encode(PRODUCTS),encode(PRODUCTS[:-1]+RISK[:1])))
        functions = ('registerRootComponent WalletApp OriginalLookup selectOriginalQuery '
                     'readSavedNativeTransferDetails readOriginalReceipt readWalletPayLocalRecords buildWalletControlView')
        lines = [f'Function<{name}>(...)'.encode() for name in functions.split()]
        lines += [b'Function<parseCapitalProductReview>(...)',b'  NewArrayWithBufferLong r1, 16, 16, 0',
                  b'Function<>(...)', b'  CreateClosure r1, r2, Function<buildWalletControlView>',
                  b'  NewArrayWithBuffer r1, 14, 14, 34']
        self.assertIn('OriginalLookup',js_scope(lines,ids,buf,offsets))
        for extra in ([b'  LoadConstString r1, "bridge-route"'],
                      [b'  NewArrayWithBuffer r1, 16, 16, 0'],
                      [b'  NewArrayWithBuffer r1, 1, 1, 63']):
            with self.assertRaises(ValueError):
                js_scope(lines+extra,ids,buf+b'\x51'+encode(RISK[:1]),offsets)


if __name__=='__main__':
    unittest.main()
