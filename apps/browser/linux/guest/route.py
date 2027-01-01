"""Client half of the guest's per-mode network boundary. No privileged operations."""
from __future__ import annotations

import array
import errno
from functools import cached_property, wraps
import json
import math
import os
from pathlib import Path
import pwd
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import time

CHAIN_MARKER = Path("/usr/lib/ynx-browser/experimental-chain")


def chain_enabled():
    try:
        info = CHAIN_MARKER.lstat()
        return (stat.S_ISREG(info.st_mode) and not (info.st_mode & 0o022) and info.st_uid == 0
                and info.st_size == 19 and CHAIN_MARKER.read_bytes() == b"ynx-chain-trial-v1\n")
    except OSError:
        return False


MODES = frozenset(("standard", "tor", "nym")) | ({"chain"} if chain_enabled() else set())
BIND = ("127.0.0.1", 19050)
STALE = 4.0
_TOR_EXPIRY = {
    "packet": "状态消息的数量、来源或时序异常",
    "gap": "状态消息间隔过长",
    "silence": "未收到新状态",
    "delayed": "窗口检查间隔过长，未能取得有效状态",
    "backlog": "状态积压期间连接阶段已变化",
    "stop": "积压的状态中已收到停止通知",
}
_TOR_STOP_OBSERVATIONS = ("watchdog_gap", "resumed", "host_link_lost", "network_changed",
                          "transport_unresponsive", "transport_exit", "listener_lost", "control_lost")
_NETNS_COOKIE = getattr(socket, "SO_NETNS_COOKIE", 71)
LABEL = {"standard": "Standard", "tor": "Tor", "nym": "Nym", "chain": "Nym＋Tor"}
# Keep the cause separate from advice. After an uncertain shutdown the
# original reason may still be shown but reconnecting must not be suggested.
DIRECTORY_FAILURES = {
    "directory_transport": ("与 Nym 节点目录的连接中断", "请稍后重试。"),
    "directory_connect_timeout": ("连接 Nym 节点目录超时", "请检查网络后重试。"),
    "directory_connect_failed": ("未能连上 Nym 节点目录", "请检查网络，稍后重新连接。"),
    "directory_request_timeout": ("等待 Nym 节点目录回应超时", "请稍后重新连接。"),
    "directory_body_read_timeout": ("Nym 已回应，读取节点列表超时", "请稍后重新连接。"),
    "directory_body_read_failed": ("Nym 已回应，但节点列表没能读完", "请重新连接。"),
    "directory_decode_failed": ("无法解码本次 Nym 节点列表", "请稍后重新连接。"),
}
REASON = {
    "cancelled": "已取消连接",
    "bootstrap_timeout": "连接超时，网络可能无法访问入口节点",
    "circuit_lost": "线路中断，网页请求已停止",
    "transport_exit": "网络客户端已退出",
    "transport_unresponsive": "网络客户端已停止响应，已中断连接",
    "transport_unavailable": "此安装包缺少对应的网络客户端",
    "listener_lost": "本地连接已中断",
    "listener_busy": "本地连接端口仍被占用，未启动新连接。请稍候再点重新连接。",
    "listener_changed": "本地连接已变更",
    "listener_conflict": "本机 Tor 连接端口已被占用。请等上次连接退出后重试",
    "listener_unconfirmed": "无法核实本机 Tor 连接，已停止联网。请稍后重试",
    "network_changed": "网络发生变化，请重新连接",
    "host_link_lost": "宿主连接状态已中断。请确认宿主网络稳定后重新连接",
    "chain_isolation": "组合线路未能建立独立连接环境",
    "chain_bridge_required": "此组合需要配套的 Tor 网桥",
    "chain_upstream": "无法确认 Tor 网桥使用的 Nym 连接",
    "chain_config": "Tor 未采用指定的 Nym 入口",
    "uplink_lost": "组合线路的 Nym 连接已中断，网页访问已暂停",
    "uplink_timeout": "等待组合线路的 Nym 连接超时",
    "resumed": "系统从休眠中恢复，连接已停止。请重新连接",
    "watchdog_gap": "连接保护未及时响应，已停止联网。请重新连接",
    "control_lost": "保护进程已退出，请重新连接",
    "expired": "未能及时确认网络状态，连接已停止。请重新连接",
    "policy_expired": "连接配置已过期",
    "policy_unavailable": "缺少有效的会话配置",
    "cleanup_unknown": "上次连接的清理状态不明，请关闭这个窗口后再试",
    "identity": "本地网络组件身份不符",
    "bootstrap": "无法建立线路",
    "bridge_config": "网桥配置无法使用，请检查配置后重试",
    "bridge_selection_conflict": "有多份网桥配置，请保留一种连接方式",
    "bridge_tls_trust": "系统信任列表不符合网桥要求，未建立连接",
    "bridge_bootstrap_timeout": "网桥连接超时。请稍后重试或检查已配置的网桥。",
    "tor_control": "Tor 未能建立控制连接",
    "control_startup_timeout": "本机 Tor 启动超时，尚未开放网页访问。可重新连接。",
    "control_auth_timeout": "本机 Tor 身份验证超时，未发出网页请求。请重新连接。",
    "control_identity_timeout": "未能及时确认本机 Tor 进程，已停止连接。请重试。",
    "control_enable_timeout": "未能确认 Tor 已启用网络，已停止连接。请重试。",
    "control_timeout": "本机 Tor 控制连接超时，浏览请求已停止。请重新连接。",
    "control_bootstrap_timeout": "启动时本机 Tor 未及时回应，尚未开放浏览。请重新连接。",
    "control_circuit_timeout": "Tor 建立线路时未及时回应，尚未开放浏览。请重新连接。",
    "control_directory_timeout": "Tor 处理目录时未及时回应，尚未开放浏览。请重新连接。",
    "control_closed": "Tor 的本地控制连接已断开，请重新连接。",
    "control_identity": "无法确认本机 Tor 进程身份，已停止连接。",
    "control_protocol": "Tor 状态响应无效，已停止连接。",
    "control_rejected": "Tor 拒绝了本地控制请求，已停止连接。",
    "control_limit": "Tor 返回的状态数据超出限制，已停止连接。",
    "gateway": "无法连接到网关",
    "directory": "无法获取可用网关",
    **{reason: cause + "。" + action for reason, (cause, action) in DIRECTORY_FAILURES.items()},
    "directory_rollover": "Nym 名单更新时间尚不确定，可稍后手动重新连接核对",
    "directory_rollover_wait_timeout": "Nym 节点列表还未更新，本次连接已停止。请稍后重新连接。",
    "directory_timestamp": "无法核实 Nym 节点的更新时间，请稍后重试",
    "directory_epoch": "Nym 节点列表正在更新，请稍后重试",
    "directory_epoch_time_mismatch": "Nym 返回的节点周期与当前时间不符，请稍后重试",
    "directory_publication_pending": "Nym 正在发布新一轮节点列表，请稍后重试",
    "directory_query_failed": "未能取得 Nym 网络信息，请重新连接",
    "directory_expired": "Nym 连接信息已过期，请重新获取",
    "directory_stale": "节点列表已过期或时钟不同步，请核对时间后重试",
    "directory_changed_during_pagination": "Nym 在加载时更新了节点列表，请重试",
    "directory_page_mismatch": "Nym 返回了不一致的节点列表，请重试",
    "directory_ambiguous": "节点信息相互矛盾，已停止连接",
    "directory_body_idle_timeout": "节点目录传输停滞，请稍后重试",
    "directory_step_timeout": "节点目录响应超时，请重试",
    "directory_policy_expired": "本次节点目录的读取授权已到期，请重新连接",
    "directory_total_timeout": "未在时限内读完节点目录，请重新连接",
    "directory_http_status": "Nym 目录服务暂时无法提供节点信息",
    "directory_json_invalid": "Nym 目录内容无法识别",
    "gateway_failed": "未能连接 Nym 网关",
    "gateway_policy_expired": "网关连接授权到期，请重新连接",
    "gateway_tcp_timeout": "连接网关超时，请检查网络后重试",
    "gateway_preflight_unreachable": "无法安全连接 Nym 网关。尚未注册，稍后可以重试",
    "gateway_tcp_failed": "连接网关失败，请稍后重试",
    "gateway_tls_timeout": "与网关建立安全连接超时，请稍后重试",
    "gateway_tls_or_wss_timeout": "连接网关时，安全握手或 WebSocket 升级超时",
    "gateway_tls_or_wss_failed": "未能与网关建立安全连接",
    "gateway_connection_closed": "Nym 网关关闭了连接，请重新连接",
    "gateway_connection_timeout": "等待 Nym 网关响应超时，请稍后重试",
    "gateway_connect_failed": "未能连接所选 Nym 网关，请重新连接",
    "gateway_client_error": "与 Nym 网关通信失败，请重新连接",
    "gateway_forward_failed": "Nym 网关无法转发数据，已暂停浏览",
    "gateway_none_available": "当前未找到可用的 Nym 网关",
    "gateway_wss_unavailable": "当前找不到支持加密连接的 Nym 网关",
    "resolution_failed": "Nym 网络地址解析失败，请稍后重试",
    "listener_bind_failed": "Nym 无法建立本地连接，请关闭此窗口后重试",
    "socks_proxy_failed": "Nym 本地代理已中断，已暂停浏览",
    "backend_output_unknown": "未能确认网络客户端的退出状态，已暂停访问",
    "backend_unexpected_exit": "网络客户端意外退出，请重新连接",
    "backend_io_failed": "启动网络客户端时读写失败，请确认虚拟机存储空间",
    "topology_insufficient": "暂时找不到可用的 Nym 路线，请稍后重试",
    "backend_signalled": "网络客户端意外终止，网页请求已暂停",
    "backend_exited": "网络客户端提前退出，网页请求已暂停",
    "initialization_failed": "Nym 未能完成首次连接",
    "provisioning_unknown": "上次网关注册结果尚未确认，已暂停重连。请保留现有资料并核对原注册结果。",
    "proof": "线路已建立，但未能确认 HTTPS 响应",
    "backend_parent_identity": "Nym 进程不属于当前连接，已停止",
    "backend_executable_unconfirmed": "无法确认正在运行的 Nym 组件，已停止",
    "backend_executable_mismatch": "Nym 程序与安装版本不符，已停止",
    "runtime_exited_before_identity": "Nym 启动时意外退出，请重新连接",
    "isolation": "浏览器网络隔离未生效，已停止请求",
    "unavailable": "网络服务未就绪，请重试",
}


# Report only the last observed step, not a diagnosis or a network grant.
TOR_PROOF_STAGES = {
    "socks": "建立出口连接", "tls": "TLS 握手", "request": "发送验证请求",
    "headers": "核对响应头", "body": "核对正文",
    "headers_empty_eof": "尚未收到响应头，连接已关闭",
    "headers_partial_eof": "响应头未收齐，连接已关闭",
}


def tor_proof_stages(message):
    steps = message.get("tor_proof_stages")
    if (type(steps) is list and len(steps) == 2
            and all(type(s) is str and s in TOR_PROOF_STAGES for s in steps)):
        return steps
    return None


def first_stop_summary(mode, reason):
    """Only send specific, non-identifying failures, never an upstream message.

    A cleanup failure takes priority. Do not suggest reconnecting in a window
    whose previous child could not be reaped.
    """
    if reason in ("transport_unresponsive", "host_link_lost", "network_changed", "policy_expired"):
        return REASON[reason]
    if mode in ("nym", "uplink") and isinstance(reason, str) and reason in DIRECTORY_FAILURES:
        return DIRECTORY_FAILURES[reason][0]
    return None


# The authenticated broker supplies only a fixed, non-identifying code.
HOST_DETAIL = {
    "host_notifications_starting": "尚未收到连续的宿主状态通知。请稍候再重新连接",
    "host_reported_unavailable": "宿主报告网络暂不可用。恢复网络后请重新连接",
    "host_generation_changed": "主机已更新连接状态。原连接已停止，请重新连接",
    "host_state_changed": "原连接的网络保护已失效，网页访问已暂停。请重新连接",
    "host_sequence_gap": "宿主状态通知不连续，连接已停止。稳定后请重新连接",
    "host_clock_gap": "宿主状态通知的时间间隔异常，连接已停止。请重新连接",
    "host_guest_gap": "虚拟机未及时处理宿主状态通知，连接已停止。请重新连接",
    "host_clock_mismatch": "宿主与虚拟机的状态通知时间不一致，连接已停止。请重新连接",
    "host_notification_timeout": "未及时收到宿主状态通知，连接已停止。请确认宿主正常运行后重新连接",
    "host_state_expired": "宿主状态通知已过期，连接已停止。请确认宿主正常运行后重新连接",
    "host_channel_closed": "宿主状态通知通道已关闭。请确认启动器仍在运行后重新连接",
    "host_channel_error": "宿主状态通知通道暂不可用。请确认启动器正常运行后重新连接",
    "host_notification_invalid": "无法核对宿主状态通知，连接已停止。请重新连接",
    "host_state_invalid": "无法核对宿主状态记录，连接已停止。请重新连接",
    "host_state_clock": "宿主状态记录的时间异常，连接已停止。请重新连接",
    "host_state_missing": "当前没有可用的宿主状态通知。请确认启动器正常运行后重新连接",
    "host_state_untrusted": "宿主状态记录无法通过安全检查。请关闭窗口并检查安装版本",
    "host_state_unreadable": "无法读取宿主状态记录。请确认启动器正常运行后重新连接",
}

for code in ("bridge_owner", "bridge_input", "bridge_public_digest", "bridge_rejected"):
    REASON[code] = REASON["bridge_config"]
for code in ("bridge_plugin_missing", "bridge_plugin", "bridge_supervision"):
    REASON[code] = "网桥组件不可用，请检查安装版本"
for code in ("tor_missing", "tor_binary", "tor_launch_denied"):
    REASON[code] = "Tor 客户端无法启动，请检查安装版本"
for code in ("config_invalid", "config_load_failed", "runtime_configuration", "runtime_policy_invalid",
             "gateway_not_active", "gateway_key_unavailable", "gateway_details_mismatch",
             "gateway_initialization_state", "directory_apis_empty"):
    REASON[code] = "Nym 会话或配置不完整，已暂停连接。请关闭窗口后重试"
for code in ("reply_storage_failed", "credential_storage_failed", "key_storage_failed",
             "gateway_storage_failed"):
    REASON[code] = "Nym 无法读写本次会话资料，已暂停连接"
for code in ("reply_session_changed", "reply_session_configuration",
             "reply_session_requires_completed_profile", "reply_session_requires_no_mutation",
             "reply_session_already_prepared"):
    REASON[code] = "Nym 会话资料无法核对，已停止联网。请关闭此窗口后重新打开"


TOR_PROBLEMS = {
    "timeout": "连接 Tor 入口超时", "refused": "Tor 入口拒绝连接",
    "reset": "Tor 入口连接中断", "no_route": "暂时无法连接 Tor 网络",
    "identity": "Tor 入口身份未通过核对", "io": "Tor 连接读写失败",
    "resources": "Tor 暂时缺少运行资源", "transport_missing": "Tor 网桥组件不可用",
    "other": "Tor 报告连接遇到问题",
}


def tor_bootstrap_hint(value):
    """Display-only, bounded whitelist. Never confers a route or a lease."""
    if not isinstance(value, dict) or not value or set(value) - {
            "phase_seconds", "severity", "problem", "recommendation", "count"}:
        return None
    if "phase_seconds" in value and (type(value["phase_seconds"]) is not int
                                      or not 0 <= value["phase_seconds"] <= 600):
        return None
    warning_keys = {"severity", "problem", "recommendation", "count"} & set(value)
    if warning_keys:
        if (value.get("severity") not in ("warn", "error")
                or not isinstance(value.get("problem"), str) or value["problem"] not in TOR_PROBLEMS
                or value.get("recommendation") not in ("ignore", "warn", "unknown")):
            return None
        if "count" in value and (type(value["count"]) is not int or not 0 <= value["count"] <= 1000000):
            return None
    return dict(value)


def preparing_tor_circuit(mode, message):
    # Display only. The current client publishes both onehop_create and
    # enough_dirinfo as "directory". Match only the latter's observed pair,
    # never infer readiness or a completed circuit from a percentage.
    return (mode == "tor" and message.get("phase") == "directory"
            and type(message.get("progress")) is int and message["progress"] == 75)


def tor_bootstrap_status(value):
    hint = tor_bootstrap_hint(value)
    if hint is None:
        return ""
    parts = []
    if "phase_seconds" in hint:
        parts.append(f"本阶段已用时 {hint['phase_seconds']} 秒")
    if "problem" in hint:
        parts.append(TOR_PROBLEMS[hint["problem"]])
        parts.append("可继续等待或取消连接")
    return " · ".join(parts)


def uptime():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def _remaining_label_seconds(boundary, now):
    # Compare in the same clock domain as the original addition. In binary
    # floating point, (128.1 + 241) - 128.1 is slightly *more* than 241.
    # This affects display only. Never shift the retry or lease boundary.
    whole = int(boundary - now)
    return whole + (now + whole < boundary)


def directory_status(hint):
    generic = "正在获取 Nym 节点目录"
    if not isinstance(hint, dict):
        return generic
    endpoint = hint.get("endpoint")
    phase = hint.get("phase")
    size = hint.get("body_bytes")
    if (endpoint not in ("epoch", "basic", "described") or type(size) is not int
            or not 0 <= size <= 4194304):
        return generic
    if endpoint == "epoch":
        return "正在核对节点更新时间"
    subject = "节点列表" if endpoint == "basic" else "节点详情"
    if phase in ("Json", "Complete"):
        return "正在校验" + subject
    if phase == "Body":
        return ("正在读取" + subject +
                (f" · 已读 {size // 1024} KiB" if size >= 1024 else ""))
    if phase == "AwaitHeaders":
        return "正在等待" + subject + "响应"
    return generic


def peer(s):
    return struct.unpack("3i", s.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))


def activated_socket(kind, path):
    if os.environ.get("LISTEN_PID") != str(os.getpid()) or os.environ.get("LISTEN_FDS") != "1":
        raise RuntimeError("only systemd socket activation can start a session")
    fd = socket.socket(fileno=3)
    fd.set_inheritable(False)
    if (fd.family != socket.AF_UNIX or fd.type != kind or fd.getsockname() != path
            or not fd.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)):
        raise RuntimeError("unexpected service endpoint")
    return fd


def frontend_path(mode):
    if mode not in MODES:
        raise ValueError("unsupported mode")
    return "/run/ynx-open-" + mode + ".sock"


def network_path(mode):
    if mode not in MODES:
        raise ValueError("unsupported mode")
    return "/run/ynx-net-" + mode + ".sock"


def loopback_only():
    """Check the UI namespace, never the uplink or the helper's namespace."""
    try:
        return [name for _, name in socket.if_nameindex()] == ["lo"]
    except OSError:
        return False


def check_isolated():
    if os.geteuid() == 0 or os.getuid() != os.geteuid():
        raise RuntimeError("unprivileged user required")
    if not loopback_only():
        raise RuntimeError("unexpected external interface")
    flags = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
    if (int(flags["NoNewPrivs"]) != 1 or int(flags["CapEff"], 16)
            or int(flags["CapPrm"], 16) or int(flags["CapBnd"], 16)):
        raise RuntimeError("isolation privileges")
    if any(os.access(p, os.W_OK) for p in ("/proc/sys/net/ipv4/ip_forward",
                                             "/proc/sys/kernel/hostname", "/sys", "/usr/lib")):
        raise RuntimeError("unexpected writable system setting")
    for filename in ("tcp", "tcp6", "udp", "udp6"):
        # A brand new view namespace has no pre-existing network sockets.
        p = Path("/proc/net") / filename
        if p.exists() and p.read_text().splitlines()[1:]:
            raise RuntimeError("unexpected network endpoint")


def cookie(s):
    return s.getsockopt(socket.SOL_SOCKET, _NETNS_COOKIE, 8)


# The broker exposes counts only when a verified Nym window opens its local
# details. These fixed names are not a list of hosts or individual transfers.
_NYM_CONNECT = ('backend_open', 'method_write', 'method_reply', 'connect_write',
                'connect_reply', 'bound_address', 'client_ack')
_NYM_COUNTS = ('no_client_bytes', 'waiting_first_backend', 'backend_bytes_seen',
               'client_read_wait', 'backend_read_wait', 'backend_write_wait', 'client_write_wait')
_NYM_WAITS = ('first_backend', 'backend_after_bytes', 'backend_write', 'client_write')


def nym_flow_note(value):
    """Translate a bounded, instantaneous summary. Never use it to grant access."""
    def bounded(n, upper):
        return type(n) is int and 0 <= n <= upper

    def counters(name, keys, maximum):
        c = value.get(name)
        return (type(c) is dict and c.keys() == set(keys)
                and all(bounded(n, maximum) for n in c.values()))

    if (type(value) is not dict
            or value.keys() != {'schema', 'state', 'activeStreams', 'streamCounts',
                                'connecting', 'maxConnectingWaitMs', 'maxWaitMs'}
            or type(value['schema']) is not int or value['schema'] != 1
            or value['state'] != 'observed' or not bounded(value['activeStreams'], 65535)
            or not counters('connecting', _NYM_CONNECT, 65535)
            or not counters('streamCounts', _NYM_COUNTS, value['activeStreams'])
            or not counters('maxConnectingWaitMs', _NYM_CONNECT, 86400000)
            or not counters('maxWaitMs', _NYM_WAITS, 86400000)):
        return None
    c, w, k = value['streamCounts'], value['maxWaitMs'], value['connecting']
    active = value['activeStreams']
    phases = sum(c[name] for name in _NYM_COUNTS[:3])
    if phases != active or sum(k.values()) > 65535:
        return None
    description = []
    if sum(k.values()):
        age = max(value['maxConnectingWaitMs'][p] for p in k if k[p]) // 1000
        description.append(f'正在建立 {sum(k.values())} 条连接，最长 {age} 秒')
    if c['waiting_first_backend']:
        elapsed = w['first_backend'] // 1000
        description.append(f"等待 Nym 首次回传 {c['waiting_first_backend']} 条，最长 {elapsed} 秒")
    if c['backend_bytes_seen']:
        elapsed = w['backend_after_bytes'] // 1000
        description.append(f"已有回传 {c['backend_bytes_seen']} 条，最长静默 {elapsed} 秒")
    if c['no_client_bytes']:
        description.append(f"等待浏览器发送 {c['no_client_bytes']} 条")
    if c['client_write_wait'] or c['backend_write_wait']:
        delay = max(w['client_write'], w['backend_write']) // 1000
        if delay:
            description.append(f'本机写入等待最长 {delay} 秒')
    if not description:
        return 'Nym 此刻没有页面连接。'
    return 'Nym 窗口 · ' + '。'.join(description) + '。传输字节不代表网页已显示。'


def _serialized(method):
    """Make the nonblocking control read and its decision one operation."""
    @wraps(method)
    def locked(self, *args, **kwargs):
        with self._control_lock:
            return method(self, *args, **kwargs)
    return locked


class Controller:
    chain_available = "chain" in MODES
    _reopening = None

    @cached_property
    def _control_lock(self):
        return threading.RLock()

    def __init__(self, mode):
        self.mode = mode
        self.opener = activated_socket(socket.SOCK_STREAM, frontend_path(mode))
        self.opener.setblocking(False)
        self.channel = None
        self.last = 0
        self.window = None
        self._opener_watch = self._control_watch = self._notify_source = None
        self.state_changed = None
        self.message = {"state": "blocked", "reason": "unavailable"}
        self._connected = False
        self._requested_stop = False
        self._had_loss = False
        self._shutdown_requested = False
        self._start()

    def _block(self, cause):
        self._connected = False
        self.message = {"state": "blocked", "reason": cause}

    @_serialized
    def _drop(self, cause):
        self._reopening = None
        self._isolation_sample = None
        self._forget_nym_flow()
        # The broker may send its final denial immediately before closing
        # the socket. Losing a channel cannot resolve an unknown operation.
        if self.retry_hold():
            self._connected = False
        else:
            self._block(cause)
        if self.channel is not None:
            self._unwatch('_control_watch')
            self.channel.close()
            self.channel = None

    def _expire(self, observation, stop=None):
        """Revoke first. Preserve only display hints, never a lease or retry ticket."""
        last = self.message
        self._drop("expired")
        if self.mode != "tor" or self.message.get("reason") != "expired":
            return
        self.message["tor_expiry"] = observation
        if (last.get("mode") == "tor" and last.get("stamp") == self.last
                and last.get("state") == "bootstrapping" and last.get("phase") in (
                    "initializing", "bridge", "relay", "handshake", "directory",
                    "consensus", "certificates", "descriptors", "circuit")):
            self.message["phase"] = last["phase"]
        if observation == "stop" and stop in _TOR_STOP_OBSERVATIONS:
            self.message["tor_stop_hint"] = stop

    def _control_eof(self):
        # Always revoke and close first. Only display a fresh, already
        # validated denial from this channel, never the packet itself.
        final = self.message
        self._drop("control_lost")
        if self.mode == "nym":
            if self.retry_hold():
                # Closing cannot resolve a previously accepted UNKNOWN. Keep
                # only its denial, never an old recovery ticket or metrics.
                held = self.message
                self.message = {"state": "blocked", "reason": held["reason"]}
                if held.get("phase") == "initializing":
                    self.message["phase"] = "initializing"
                if first_stop_summary("nym", held.get("first_stop")):
                    self.message["first_stop"] = held["first_stop"]
                return
            stamp, reason = final.get("stamp"), final.get("reason")
            if (final.get("mode") != "nym" or final.get("state") != "blocked"
                    or type(stamp) not in (int, float) or not math.isfinite(stamp)
                    or stamp != self.last or not -0.1 <= uptime() - stamp < STALE
                    or type(reason) is not str or reason not in REASON or not (
                        reason.startswith(("directory_", "gateway_", "backend_", "runtime_", "reply_"))
                        or reason in ("directory", "gateway", "policy_expired", "policy_unavailable",
                                      "host_link_lost", "network_changed", "cancelled", "expired",
                                      "listener_lost", "listener_changed", "listener_conflict",
                                      "listener_unconfirmed", "listener_bind_failed", "transport_exit",
                                      "transport_unavailable", "transport_unresponsive", "bootstrap_timeout",
                                      "identity", "isolation", "resumed", "watchdog_gap",
                                      "initialization_failed", "resolution_failed", "socks_proxy_failed",
                                      "topology_insufficient", "config_invalid", "config_load_failed",
                                      "credential_storage_failed", "key_storage_failed"))):
                return
            self.message["reason"] = reason
            phase, detail = final.get("phase"), final.get("host_detail")
            if phase in ("directory", "checking_gateway", "initializing", "gateway"):
                self.message["phase"] = phase
            if reason == "host_link_lost" and type(detail) is str and detail in HOST_DETAIL:
                self.message["host_detail"] = detail
            boundary = final.get("next_epoch")
            if (reason == "directory_rollover" and type(boundary) in (int, float)
                    and math.isfinite(boundary) and boundary > 0 and stamp - 300 <= boundary <= stamp + 300):
                self.message["next_epoch"] = boundary
            return
        if (self.mode != "tor" or self.retry_hold() or final.get("mode") != "tor"
                or final.get("state") != "blocked"):
            return
        stamp, reason = final.get("stamp"), final.get("reason")
        if (type(stamp) not in (int, float) or stamp != self.last
                or not -0.1 <= uptime() - stamp < STALE or type(reason) is not str
                or reason not in REASON or not (
                    reason.startswith(("tor_", "control_", "bridge_"))
                    or reason in ("proof", "host_link_lost", "network_changed", "cancelled",
                                  "listener_lost", "listener_changed", "listener_conflict",
                                  "listener_unconfirmed", "transport_exit", "transport_unavailable",
                                  "bootstrap", "bootstrap_timeout", "circuit_lost", "identity",
                                  "transport_unresponsive", "resumed", "watchdog_gap"))):
            return
        self.message["reason"] = reason
        detail, phase = final.get("host_detail"), final.get("phase")
        if reason == "host_link_lost" and type(detail) is str and detail in HOST_DETAIL:
            self.message["host_detail"] = detail
        elif reason == "proof":
            steps = tor_proof_stages(final)
            if steps:
                self.message["tor_proof_stages"] = steps
        elif reason in ("bootstrap_timeout", "bridge_bootstrap_timeout") and phase in (
                "initializing", "bridge", "relay", "handshake", "directory", "consensus",
                "certificates", "descriptors", "circuit"):
            self.message["phase"] = phase
            if preparing_tor_circuit(self.mode, final):
                self.message["progress"] = final["progress"]

    def _isolation_current(self, *, fresh=False):
        # The network namespace and systemd policy remain the enforcement
        # boundary. Revoke the control channel as well if the UI can no longer
        # confirm its network view. This check never establishes a lease.
        if self.mode == "standard":
            return True
        now = time.monotonic()
        sample = getattr(self, "_isolation_sample", None)
        if (not fresh and self.channel is not None and sample is not None
                and sample[0] is self.channel and 0 <= now - sample[1] < 0.30):
            return True
        if not loopback_only():
            self._drop("isolation")
            return False
        self._isolation_sample = (self.channel, now) if self.channel is not None else None
        return True

    def _start(self):
        if not self._isolation_current(fresh=True):
            return
        self.connect_started = uptime()
        self._requested_stop = False
        self._had_loss = False
        self._connected = False
        self.message = {"state": "starting"}
        ch = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        try:
            ch.settimeout(1)
            path = network_path(self.mode)
            meta = os.lstat(path)
            if (not stat.S_ISSOCK(meta.st_mode) or meta.st_mode & 0o077
                    or meta.st_uid != os.getuid()):
                raise PermissionError("untrusted channel path")
            # A retiring broker can still hold the isolated listener. Reserve
            # the same port before asking systemd for a new instance, or a
            # failed bind leaves a closed request in the activation backlog.
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
                listener.bind(BIND)
                ch.connect(path)
                # systemd created the control socket. Verify the peer before
                # listening or transferring a descriptor to it.
                if peer(ch)[:2] != (1, 0):
                    raise PermissionError("invalid activator")
                self.last = uptime()
                listener.listen(64)
                packet = b"attach:" + self.mode.encode("ascii")
                rights = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [listener.fileno()]))]
                if ch.sendmsg([packet], rights) != len(packet):
                    raise BrokenPipeError()
            ch.setblocking(False)
            self.channel = ch
            if self.window is not None:
                self._watch_channel()
        except (OSError, ValueError) as exc:
            ch.close()
            busy = isinstance(exc, OSError) and exc.errno == errno.EADDRINUSE
            self._block("listener_busy" if busy else "unavailable")

    @_serialized
    def _poll(self):
        """Return True only for a clean EOF already processed here."""
        if self.channel is None:
            return
        try:
            prior_check = getattr(self, "_checked_at", None)
            self._checked_at = uptime()
            # A busy GUI can fall behind a continuous sequence of progress
            # reports. A private backlog is display-only and only before the
            # broker even starts checking HTTPS. Never admit a queued lease.
            # The independent broker watchdog and link checks stay in force.
            catching_up = False
            was_connected = self._connected
            for index in range(41):
                try:
                    packet = self.channel.recv(2048)
                except BlockingIOError:
                    break
                if not packet:
                    self._control_eof()
                    return True
                msg = json.loads(packet)
                stamp = msg["stamp"]
                now = uptime()
                if (index == 40 or msg["mode"] != self.mode or type(stamp) not in (int, float)
                        or not math.isfinite(stamp) or stamp < self.last or stamp > now + 0.1):
                    self._expire("packet")
                    return
                if self.retry_hold():
                    # A late packet cannot authorize another operation. Keep
                    # reading ordinary repeated denials until the channel ends.
                    if (msg.get("state") != "blocked" or msg.get("reason") != self.message.get("reason")
                            or now - stamp >= STALE):
                        self._drop("control_lost")
                        return
                    self.last = stamp
                    continue
                catching_up = catching_up or now - stamp >= STALE
                if catching_up:
                    if self.mode != "standard":
                        if msg["state"] == "blocked":
                            # Only carry a denial and its bounded cause across
                            # close, never status authority or a reply ticket.
                            reason = msg.get("reason")
                            detail = msg.get("host_detail")
                            self._drop(reason if isinstance(reason, str) and reason in REASON else "expired")
                            if (self.mode == "nym" and msg.get("phase") == "initializing"
                                    and reason in ("gateway_tls_or_wss_timeout", "gateway_tls_or_wss_failed")):
                                self.message["phase"] = "initializing"
                            if (reason == "host_link_lost" and isinstance(detail, str)
                                    and detail in HOST_DETAIL):
                                self.message["host_detail"] = detail
                            return
                        previous = self.message.get("state")
                        valid = (self.mode in ("tor", "nym") and not self._connected
                                 and previous in ("starting", "bootstrapping")
                                 and (msg["state"] == "bootstrapping" or
                                      previous == msg["state"] == "starting"))
                    else:
                        valid = (msg["state"] in ("starting", "ready")
                                 and (not self._connected or msg["state"] == "ready"))
                    if not valid or stamp - self.last >= STALE or self._had_loss or self._requested_stop:
                        if msg["state"] == "stopping":
                            self._expire("stop", msg.get("reason"))
                        else:
                            self._expire("gap" if stamp - self.last >= STALE else "backlog")
                        return
                elif self.mode != "standard" and stamp - self.last >= STALE and msg["state"] == "ready":
                    # A recent timestamp cannot conceal a missing interval.
                    self._expire("gap")
                    return
                if self._reopening is not None:
                    # A blocked heartbeat may cross the user's reconnect
                    # command. Broker.begin always emits starting first on
                    # this ordered channel. Until then an exact repeat cannot
                    # re-offer the old button/ticket or extend its deadline.
                    # Compare JSON types too (e.g. true is not ticket 1).
                    channel, prior = self._reopening
                    if channel is self.channel:
                        if stamp < prior["stamp"]:
                            self._expire("packet")
                            return
                        if (msg["state"] == "blocked"
                                and json.dumps(dict(msg, stamp=prior["stamp"]), sort_keys=True)
                                == json.dumps(prior, sort_keys=True)):
                            # Check wire order without refreshing self.last.
                            self._reopening = channel, msg
                            continue
                    self._reopening = None
                self.last = stamp
                if self._connected and msg["state"] != "ready":
                    self._had_loss = True
                self._connected = msg["state"] == "ready" and not self._requested_stop and not self._had_loss
                self._observe_nym_flow(msg)
                self.message = msg
            if uptime() - self.last >= STALE:
                late = prior_check is not None and self._checked_at - prior_check >= STALE
                self._expire("delayed" if late else "silence")
            elif self._connected:
                # Drain queued denials before considering a ready packet. The
                # lock prevents a provisional ready state escaping this poll.
                self._isolation_current(fresh=not was_connected)
        except (OSError, ValueError, TypeError, KeyError, OverflowError):
            self._drop("control_lost")

    def attach(self, window):
        self.window = window
        from gi.repository import GLib
        self._loop = GLib
        self._opener_watch = GLib.io_add_watch(self.opener.fileno(), GLib.PRIORITY_DEFAULT,
                                              GLib.IO_IN, self._present)
        self._watch_channel()
        if getattr(self, "mode", None) in ("tor", "nym", "chain"):
            self._start_monitor()
        if getattr(self, '_shutdown_requested', False):
            GLib.idle_add(self.request_shutdown, priority=GLib.PRIORITY_HIGH)

    @_serialized
    def _start_monitor(self):
        if getattr(self, "_monitor", None) is not None:
            return
        stop = threading.Event()
        worker = threading.Thread(target=self._monitor_channel, args=(stop,),
                                  name="ynx-route-status", daemon=True)
        self._monitor = stop, worker
        try:
            worker.start()
        except RuntimeError:
            self._monitor = None
            self._drop("control_lost")
            raise

    def _monitor_channel(self, stop):
        # Cold WebKit and GTK's save chooser can occupy the main thread for
        # longer than STALE on software emulation. Drain only if GTK is late.
        # The same validator consumes every packet, never refreshes the stamp
        # itself, and still closes on silence, loss of isolation, gaps, HUP or bad data.
        # GTK widgets and user callbacks remain on the original main context.
        while not stop.wait(0.35):
            with self._control_lock:
                if stop.is_set() or self.channel is None:
                    continue
                try:
                    before = self._display_state()
                    if uptime() - getattr(self, "_checked_at", 0) >= 0.7:
                        self._poll()
                    # A busy channel does not prove isolation. Check even
                    # when GTK is consuming every heartbeat promptly.
                    if self.channel is not None:
                        self._isolation_current(fresh=True)
                    if before != self._display_state() and self.state_changed and self._notify_source is None:
                        self._notify_source = self._loop.idle_add(self._notify)
                except Exception:
                    self._drop("control_lost")

    def _unwatch(self, name):
        watch = getattr(self, name, None)
        if watch is not None:
            setattr(self, name, None)
            self._loop.source_remove(watch)

    def _watch_channel(self):
        if self.channel is None or self._control_watch is not None:
            return
        gl = self._loop
        self._control_watch = gl.io_add_watch(self.channel.fileno(), gl.PRIORITY_DEFAULT,
                                              gl.IO_IN | gl.IO_HUP | gl.IO_ERR | gl.IO_NVAL,
                                              self._control_ready, self.channel)

    @_serialized
    def _control_ready(self, _source, condition, channel):
        # Descriptors can be reused on reconnect. Compare the object before
        # consuming anything. _poll still checks every lease and peer state.
        if self.channel is not channel or self.window is None:
            return False
        gl = self._loop
        before = self._display_state()
        if condition & (gl.IO_HUP | gl.IO_ERR | gl.IO_NVAL):
            # SOCK_SEQPACKET can report the last packet and HUP together.
            # Drain with normal peer/time checks and always revoke before
            # returning to GTK, including if the very last packet was ready.
            eof = False
            if condition & gl.IO_IN and not condition & gl.IO_NVAL:
                eof = self._poll() is True
            if self.mode not in ("tor", "nym") or condition & (gl.IO_ERR | gl.IO_NVAL):
                self._drop('control_lost')
            elif not eof:
                self._control_eof()
        else:
            self._poll()
        after = self._display_state()
        if before != after and self.state_changed and self._notify_source is None:
            self._notify_source = gl.idle_add(self._notify)
        return self.channel is channel

    def _display_state(self):
        # A one-minute Nym warning changes while the route remains ready.
        # Neither the traffic counters nor the per-packet clock need a redraw.
        state = (self._connected, *(self.message.get(key) for key in (
            "state", "phase", "reason", "expiring", "first_stop")))
        # Only a visible change to Tor's progress, wait or warning text
        # should wake the UI between two reports about the same phase.
        if self.mode == "tor" and self.message.get("state") == "bootstrapping":
            return (*state, self._stage())
        return state

    def _notify(self):
        with self._control_lock:
            self._notify_source = None
        if self.window is not None and self.state_changed:
            self.state_changed()
        return False

    def _present(self, *_):
        if self.window is None:
            return False
        for _ in range(8):
            try:
                conn, _ = self.opener.accept()
            except BlockingIOError:
                break
            conn.close()
            self.window.present()
            self._focus()
        self._poll()
        return True

    def _focus(self):
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notifier:
                notifier.setblocking(False)
                notifier.sendto(self.mode.encode("ascii"), "/run/ynx-focus.sock")
        except OSError:
            # The seat has keyboard shortcuts as an independent focus mechanism.
            pass

    @_serialized
    def ready(self):
        self._poll()
        return self._connected

    def _forget_nym_flow(self):
        self._nym_sample = self._nym_pending = None

    def _observe_nym_flow(self, msg):
        # Run only after the ordinary state/age checks. An optional sample
        # cannot refresh authority, extend a deadline, or survive a new route.
        sample = msg.pop('nym_flow', None)
        if (not self._connected or self.mode != 'nym'
                or type(msg.get('nym_flow_version')) is not int or msg.get('nym_flow_version') != 1):
            self._forget_nym_flow()
            return
        pending = getattr(self, '_nym_pending', None)
        if sample is None or pending is None:
            return
        channel, requested = pending
        self._nym_pending = None
        stamp = msg['stamp']
        self._nym_sample = None
        if channel is self.channel and 0 <= stamp - requested < STALE:
            note = nym_flow_note(sample)
            if note:
                self._nym_sample = (channel, stamp, note)

    @_serialized
    def nym_flow_details(self):
        """Called by the expanded details panel, never by a navigation."""
        if self.mode != 'nym':
            return None
        self._poll()
        if (not self._connected or self.channel is None or self.message.get('state') != 'ready'
                or self._requested_stop or self._had_loss
                or type(self.message.get('nym_flow_version')) is not int
                or self.message.get('nym_flow_version') != 1):
            self._forget_nym_flow()
            return None
        now = uptime()
        got, pending = getattr(self, '_nym_sample', None), getattr(self, '_nym_pending', None)
        if got and (got[0] is not self.channel or not 0 <= now - got[1] < STALE):
            self._nym_sample = got = None
        if pending and (pending[0] is not self.channel or not 0 <= now - pending[1] < STALE):
            self._nym_pending = pending = None
        if not pending and (not got or now - got[1] >= 2):
            try:
                if self.channel.send(b'nym-flow') == len(b'nym-flow'):
                    self._nym_pending = (self.channel, now)
            except OSError:
                # Observation is optional. Let the ordinary monitor deal
                # with control socket health, without ever issuing a retry.
                pass
        return got[2] if got else None

    @_serialized
    def connection_details(self):
        self._poll()
        snapshot = self.message
        count = snapshot.get('accepted')
        if (not self._connected or snapshot.get('state') != 'ready'
                or type(count) is not int or not 0 <= count <= 2**53):
            return None
        if self.mode == "standard":
            return count, loopback_only()
        if not self._isolation_current(fresh=True):
            return None
        return count, True

    @_serialized
    def connection_stage(self):
        """Display the last accepted phase only. No I/O or admission decisions."""
        if self._connected:
            return None
        state, phase, reason = (self.message.get(k) for k in ("state", "phase", "reason"))
        phase = phase if isinstance(phase, str) else ""
        reason = reason if isinstance(reason, str) and reason in REASON else ""
        stage = ""
        if state == "checking" or reason == "proof":
            stage = "HTTPS 连通性验证"
        elif self.mode in ("tor", "chain") and reason in ("listener_conflict", "listener_unconfirmed"):
            stage = "核对本地 Tor 连接"
        elif preparing_tor_circuit(self.mode, self.message):
            stage = "准备 Tor 线路"
        elif self.mode == "nym" and reason == "provisioning_unknown":
            stage = "核对 Nym 网关注册结果"
        elif self.mode == "nym" or self.mode == "chain" and phase.startswith("nym_"):
            stage = {"directory": "读取 Nym 节点目录", "checking_gateway": "Nym 网关预检",
                     "initializing": "首次注册 Nym 网关", "gateway": "连接 Nym 网关",
                     "proof": "Nym 出口验证"}.get(phase.removeprefix("nym_"), "")
            if not stage and reason.startswith("gateway_"):
                stage = "Nym 网关"
        elif self.mode in ("tor", "chain"):
            stage = {"bridge": "连接 Tor 网桥", "relay": "连接 Tor 中继", "handshake": "Tor 握手",
                     "directory": "读取 Tor 目录", "consensus": "更新 Tor 网络信息",
                     "certificates": "验证 Tor 目录签名", "descriptors": "读取 Tor 中继信息",
                     "circuit": "建立 Tor 线路", "initializing": "启动 Tor"}.get(phase, "")
        lines = ["阶段 · " + (stage or ("启动连接" if state == "starting" else "暂无可核对的阶段"))]
        if state in ("blocked", "stopping") and reason:
            lines.append("原因码 · " + reason)
            if self.mode == "tor" and reason == "expired" and self.channel is None:
                observed = self.message.get("tor_expiry")
                if type(observed) is str and observed in _TOR_EXPIRY:
                    lines.append("本机状态 · " + _TOR_EXPIRY[observed])
                    hint = self.message.get("tor_stop_hint")
                    if observed == "stop" and type(hint) is str and hint in _TOR_STOP_OBSERVATIONS:
                        lines.append("服务报告 · " + hint)
            if self.mode == "tor" and reason == "proof":
                steps = tor_proof_stages(self.message)
                if steps:
                    lines.append("首站 · " + TOR_PROOF_STAGES[steps[0]])
                    lines.append("备用站 · " + TOR_PROOF_STAGES[steps[1]])
            elif reason == "gateway_preflight_unreachable":
                lines.append("网关预检未通过，尚未发起注册。")
            elif reason in ("gateway_tls_or_wss_timeout", "gateway_tls_or_wss_failed"):
                lines.append("无法确认 TLS 握手或 WebSocket 升级已完成。")
            elif reason == "provisioning_unknown":
                lines.append("无法判断上次注册是否完成。未再次提交。")
        return "\n".join(lines)

    @_serialized
    def recent_standard_issue(self):
        # Read a normalized observation from the current heartbeat only.
        # Do not poll, open a socket, or touch route authority for a UI hint.
        message = self.message
        if (self.mode != "standard" or not self._connected or self._requested_stop
                or message.get("mode") != self.mode or message.get("state") != "ready"):
            return None
        value, stamp = message.get("standard_issue"), message.get("stamp")
        if type(value) is not dict or value.keys() != {"cause", "observed"}:
            return None
        cause, seen = value["cause"], value["observed"]
        now = uptime()
        if (type(cause) is not str or not 0 < len(cause) <= 32
                or not cause.isascii() or not cause.replace("_", "").isalpha()
                or type(seen) not in (int, float) or type(stamp) not in (int, float)
                or not (0 <= seen <= stamp <= now and now - stamp < STALE and now - seen < 30)):
            return None
        return cause

    @_serialized
    def retry_hold(self):
        """A terminal unknown result is not permission to start another run."""
        if self.message.get("state") != "blocked":
            return None
        reason = self.message.get("reason")
        if reason in ("cleanup_unknown", "provisioning_unknown"):
            return REASON[reason]
        # The existing init command runs only after the registration intent
        # has been recorded. Never apply this to checking_gateway or runtime.
        if (self.mode == "nym" and self.message.get("phase") == "initializing"
                and reason in ("gateway_tls_or_wss_timeout", "gateway_tls_or_wss_failed")
                and "new_reply" not in self.message):
            return REASON["provisioning_unknown"]
        return None

    @_serialized
    def can_retry(self):
        self._poll()
        return self.message.get("state") == "blocked" and not self.retry_hold()

    @_serialized
    def is_connecting(self):
        self._poll()
        return not self._requested_stop and self.message.get("state") in {
            "starting", "bootstrapping", "checking"
        }

    @_serialized
    def status(self):
        self._poll()
        text = self._stage()
        if (self.mode != "standard" and not self._connected and not self._requested_stop
                and not (self.mode == "nym" and self.message.get("phase") == "directory"
                         and self.message.get("directory_retry_at") is not None)
                and self.message.get("state") in ("starting", "bootstrapping", "checking")):
            seconds = int(uptime() - self.connect_started)
            if seconds >= 1:
                label = "总用时 " if self.mode == "tor" else ""
                text += f" · {label}{seconds} 秒"
        return text

    def _stage(self):
        state = self.message.get("state")
        if self._connected:
            if self.mode == "nym":
                hint = self.message.get("expiring")
                if hint == "directory_epoch":
                    return "节点目录即将换期。约一分钟内将停止联网和下载，届时请重新连接。"
                if hint == "session_duration":
                    return "本次会话将在一分钟内到期，下载会中止。到期后请重新连接。"
            return ("普通网络" if self.mode == "standard" else LABEL[self.mode] + " · 已连接")
        if self._requested_stop and state != "blocked":
            return "正在停止连接…"
        if state == "starting":
            if self.mode == "tor" and self.message.get("phase") == "local_directory":
                return "正在用本机缓存的节点目录启动 Tor"
            return "正在启动 " + LABEL[self.mode]
        if state == "bootstrapping":
            pct = self.message.get("progress")
            if type(pct) is not int or not 0 <= pct <= 100:
                pct = 0
            if self.mode == "chain" and self.message.get("phase", "").startswith("nym_"):
                return {"nym_checking_gateway": "正在确认上游 Nym 网关可用性",
                        "nym_gateway": "正在连接上游 Nym 网关", "nym_directory": "正在获取 Nym 目录",
                        "nym_initializing": "正在初始化 Nym 会话", "nym_proof": "正在验证 Nym 出口"
                        }.get(self.message["phase"], "正在启动上游 Nym")
            if self.mode in ("tor", "chain"):
                detail = {"initializing": "正在启动 Tor", "bridge": "正在连接 Tor 网桥",
                          "relay": "正在连接 Tor 中继", "handshake": "正在核实 Tor 连接",
                          "directory": "正在获取 Tor 目录", "consensus": "正在更新 Tor 网络信息",
                          "certificates": "正在验证目录签名", "descriptors": "正在获取 Tor 中继信息",
                          "circuit": "正在建立 Tor 线路"}.get(self.message.get("phase"), "正在连接 Tor")
                # Tor can report done before it confirms a circuit. HTTPS
                # is a separate, later gate. Neither is ready at this point.
                if pct == 100:
                    status = "正在等待 Tor 确认线路"
                elif preparing_tor_circuit(self.mode, self.message):
                    status = f"正在准备 Tor 线路 · {pct}%"
                else:
                    status = detail + (f" · {pct}%" if pct else "…")
                hint = tor_bootstrap_status(self.message.get("tor_bootstrap"))
                return status + (" · " + hint if hint else "")
            if self.message.get("phase") == "directory":
                retry_at = self.message.get("directory_retry_at")
                if self.mode == "nym" and type(retry_at) in (int, float):
                    now = uptime()
                    if now < retry_at <= now + 110:
                        return f"Nym 节点列表正在更新，约 {_remaining_label_seconds(retry_at, now)} 秒后自动重试"
                    if now - 110 <= retry_at <= now:
                        return "正在等待新的 Nym 节点列表…"
                return directory_status(self.message.get("directory"))
            return {"checking_gateway": "正在确认 Nym 网关可用性",
                    "gateway": "正在连接 Nym 网关",
                    "initializing": "正在初始化 Nym 会话"}.get(self.message.get("phase"), "Nym 正在连接…")
        if state == "checking":
            return LABEL[self.mode] + " · 正在验证 HTTPS 连接"
        reason = self.message.get("reason", "")
        if reason in ("gateway_tls_or_wss_timeout", "gateway_tls_or_wss_failed") and self.retry_hold():
            return REASON[reason] + "。" + REASON["provisioning_unknown"]
        if self.mode == "tor" and state == "blocked" and reason == "proof" and not self._requested_stop:
            steps = tor_proof_stages(self.message)
            if steps and all(s in ("headers_empty_eof", "headers_partial_eof") for s in steps):
                return "两次 HTTPS 验证都在收到完整响应前中断。请点「重新连接」。"
        if reason == "cleanup_unknown":
            first = first_stop_summary(self.mode, self.message.get("first_stop"))
            if first:
                return first.rstrip("。") + "。上次连接尚未确认退出，请关闭此窗口后重新打开。"
        if self.mode == "nym" and reason == "policy_expired":
            return "本次 Nym 会话已到期，联网已停止。请重新连接以核对最新节点目录。"
        if self.mode in ("tor", "chain") and reason in ("bootstrap_timeout", "bridge_bootstrap_timeout"):
            if preparing_tor_circuit(self.mode, self.message):
                return "Tor 准备线路超时，请重新连接"
            stage = {"descriptors": "获取中继信息", "directory": "获取节点目录",
                     "consensus": "更新网络信息", "certificates": "验证目录签名",
                     "circuit": "建立线路"}.get(self.message.get("phase"))
            if stage:
                return f"Tor {stage}超时，请重新连接"
        if reason == "host_link_lost":
            detail = self.message.get("host_detail")
            if isinstance(detail, str):
                return HOST_DETAIL.get(detail, REASON["host_link_lost"])
            return REASON["host_link_lost"]
        if self.mode == "nym" and reason == "directory_rollover":
            boundary = self.message.get("next_epoch")
            now = uptime()
            if type(boundary) in (float, int) and math.isfinite(boundary) and boundary > 0:
                if now < boundary <= now + 300:
                    return f"Nym 预计 {_remaining_label_seconds(boundary, now)} 秒后换期，到点后可手动重新连接核对名单"
                if boundary <= now:
                    return "预计换期时间已到，可手动重新连接核对名单；名单可能尚未更新"
        if isinstance(reason, str) and reason.startswith("control_") and reason != "control_lost":
            return REASON.get(reason, REASON["tor_control"]) if self.mode in ("tor", "chain") else "连接控制已中断"
        return REASON.get(reason, "连接中断，请重试")

    def launch(self, mode):
        if mode == self.mode and self.window is not None:
            self.window.present()
            self._focus()
            return
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(1.0)
            client.connect(frontend_path(mode))

    @_serialized
    def cancel(self):
        self._forget_nym_flow()
        self._connected = False
        self._requested_stop = True
        if self.channel is not None:
            try:
                self.channel.send(b"cancel")
                return
            except OSError:
                pass
        self._drop("cancelled")

    @_serialized
    def new_reply_offer(self):
        if (self.mode != "nym" or self.channel is None or self.message.get("state") != "blocked"
                or self.retry_hold()):
            return None
        ticket = self.message.get("new_reply")
        return ticket if type(ticket) is int and 0 < ticket < 10**13 else None

    @_serialized
    def reconnect(self, *, new_reply=None):
        self._poll()
        hold = self.retry_hold()
        if hold:
            raise RuntimeError(hold)
        if (new_reply != self.new_reply_offer() or new_reply is not None and type(new_reply) is not int
                or "new_reply" in self.message and new_reply is None):
            raise RuntimeError("连接状态已改变，请核对后重试")
        if self.channel is None:
            self._start()
            return
        if self.message.get("state") != "blocked" or not self._isolation_current(fresh=True):
            return
        try:
            self._forget_nym_flow()
            self._had_loss = self._requested_stop = self._connected = False
            self.connect_started = uptime()
            if (self.mode in ("tor", "nym") and self.message.get("mode") == self.mode
                    and type(self.message.get("stamp")) in (int, float)
                    and self.message["stamp"] == getattr(self, "last", None)):
                self._reopening = self.channel, self.message
            self.message = {"state": "starting"}
            packet = b"connect" if new_reply is None else b"new-reply:" + str(new_reply).encode("ascii")
            if self.channel.send(packet) != len(packet):
                raise BrokenPipeError()
        except OSError:
            self._drop("control_lost")

    def request_shutdown(self):
        # The service's SIGTERM is delivered through the GTK main loop. Use
        # the same delete-event path as a user closing the window: it flushes
        # the ordinary profile and can refuse closure when saving failed.
        # Never report success or terminate WebKit behind that decision.
        self._shutdown_requested = True
        if self.window is not None:
            self.window.close()
        return False

    def close(self):
        pair = getattr(self, "_monitor", None)
        if pair is not None:
            stop, worker = pair
            stop.set()
            worker.join()
            self._monitor = None
        self._unwatch('_notify_source')
        self._unwatch('_opener_watch')
        self.state_changed = None
        self._drop("cancelled")
        self.opener.close()
        self.window = None


def start_input():
    """Pinyin per window, on its own session bus and with no input history on disk."""
    runtime = Path(os.environ["XDG_RUNTIME_DIR"]) / "ime"
    config = runtime / "config"
    profile = config / "fcitx5"
    for directory in (runtime, config, profile, runtime / "data", runtime / "cache"):
        directory.mkdir(exist_ok=True, mode=0o700)
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) != 0o700):
            raise RuntimeError("invalid input method directory")
    with (profile / "profile").open("x", encoding="utf-8") as handle:
        handle.write("""[Groups/0]
Name=YNX
Default Layout=us
DefaultIM=pinyin

[Groups/0/Items/0]
Name=keyboard-us
Layout=

[Groups/0/Items/1]
Name=pinyin
Layout=

[GroupOrder]
0=YNX
""")
    env = dict(os.environ, HOME=str(runtime), XDG_CONFIG_HOME=str(config),
               XDG_DATA_HOME=str(runtime / "data"), XDG_CACHE_HOME=str(runtime / "cache"))
    # Only the local dictionary and the GTK D-Bus frontend are used. In
    # particular, do not enable shared compositor input or network suggestions.
    proc = subprocess.Popen(["/usr/bin/fcitx5", "-D", "--disable", "all", "--enable",
                              "keyboard,dbus,dbusfrontend,pinyin,punctuation,classicui,wayland",
                              "--verbose", "*=2"], env=env, close_fds=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    os.environ["GTK_IM_MODULE"] = "fcitx5"
    return proc


def close_helper(proc):
    if proc is None:
        return
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def install_shutdown_handler(controller, loop):
    """Forward TERM to the owner of the GTK window, never re-enter a save."""
    previous = signal.getsignal(signal.SIGTERM)

    def terminate(_number, _frame):
        # Keep the systemd deadline. A hung or declined close is not an exit 0.
        loop.idle_add(controller.request_shutdown, priority=loop.PRIORITY_HIGH)

    signal.signal(signal.SIGTERM, terminate)
    return previous


def main():
    mode, = sys.argv[1:]
    if mode not in MODES or pwd.getpwuid(os.getuid()).pw_name != "ynx-" + mode:
        raise SystemExit("unexpected browser identity")
    check_isolated()
    if not stat.S_ISSOCK(os.stat(os.environ["WAYLAND_DISPLAY"]).st_mode):
        raise SystemExit("unexpected display")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    # Do not share a session bus with the other modes or any desktop services.
    # A portal accessible on the user's desktop could open a URI externally.
    bus = subprocess.Popen(["/usr/bin/dbus-daemon", "--session", "--nofork",
                            "--print-address=1", "--nopidfile", "--nosyslog"],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, close_fds=True)
    address = bus.stdout.readline(4096).strip().decode("ascii")
    if not address.startswith("unix:") or ";" in address:
        bus.terminate()
        raise RuntimeError("private bus unavailable")
    bus.stdout.close()
    os.environ["DBUS_SESSION_BUS_ADDRESS"] = address
    os.environ["XDG_CACHE_HOME"] = os.environ["XDG_RUNTIME_DIR"] + "/cache"
    for path in (Path.home() / "Downloads", Path(os.environ["XDG_CACHE_HOME"])):
        path.mkdir(mode=0o700, exist_ok=True)
    from gi.repository import GLib
    GLib.set_prgname("ynx-" + mode)
    GLib.set_application_name("YNX Browser")
    controller = Controller(mode)
    previous_term = install_shutdown_handler(controller, GLib)
    ime = None
    try:
        try:
            ime = start_input()
        except (OSError, RuntimeError):
            # An unavailable keyboard must not break normal Latin input.
            os.environ["GTK_IM_MODULE"] = "wayland"
        from ui.browser import run
        run(mode, controller)
    finally:
        try:
            controller.close()
            close_helper(ime)
            close_helper(bus)
        finally:
            signal.signal(signal.SIGTERM, previous_term)


if __name__ == "__main__":
    main()
