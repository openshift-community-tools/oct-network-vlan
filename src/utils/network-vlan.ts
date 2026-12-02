/**
 * Bridge/localnet discovery, NAD/CUDN generation, and inventory for the Network VLAN tool.
 */

export type VlanNetworkType = 'linux-bridge' | 'ovn-localnet';

export type NmstateInterfaceStatus = {
  name?: string;
  type?: string;
  state?: string;
  'mac-address'?: string;
  mtu?: number;
  controller?: string;
  bridge?: {
    port?: Array<{ name?: string; vlan?: BridgePortVlan } | string>;
  };
  vlan?: {
    'base-iface'?: string;
    id?: number;
  };
  ethernet?: {
    speed?: number;
  };
};

/** NMState VLAN settings of a Linux bridge port (VLAN filtering). */
export type BridgePortVlan = {
  mode?: string;
  'trunk-tags'?: Array<{ id?: number; 'id-range'?: { min?: number; max?: number } }>;
  /** Native VLAN of a trunk port when enable-native is true. */
  tag?: number;
  'enable-native'?: boolean;
};

export type NodeNetworkStateKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  status?: {
    currentState?: {
      interfaces?: NmstateInterfaceStatus[];
    };
  };
};

export type NncpDesiredInterface = {
  name?: string;
  type?: string;
  state?: string;
  bridge?: {
    port?: Array<{ name?: string } | string>;
  };
};

export type NncpOvnBridgeMapping = {
  localnet: string;
  bridge: string;
  state?: string;
};

export type NncpKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  spec?: {
    nodeSelector?: Record<string, string>;
    desiredState?: {
      interfaces?: NncpDesiredInterface[];
      ovn?: {
        'bridge-mappings'?: NncpOvnBridgeMapping[];
      };
    };
  };
};

export type NetworkAttachmentDefinitionKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    namespace: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    ownerReferences?: Array<{ kind?: string; name?: string }>;
  };
  spec?: {
    config?: string;
  };
};

/**
 * NADs that OVN-Kubernetes generates for a (Cluster)UserDefinedNetwork in each
 * selected namespace. OVN copies the network's labels onto them (including our
 * managed-by label), but they are part of the CUDN, not separate networks.
 */
export function isUdnGeneratedNad(nad: NetworkAttachmentDefinitionKind): boolean {
  if ((nad.metadata.ownerReferences || []).some((o) => o.kind === 'ClusterUserDefinedNetwork' || o.kind === 'UserDefinedNetwork')) {
    return true;
  }
  return 'k8s.ovn.org/user-defined-network' in (nad.metadata.labels || {});
}

/** spec.network.localnet of a ClusterUserDefinedNetwork (k8s.ovn.org/v1). */
export type CudnLocalNet = {
  physicalNetworkName?: string;
  /** Only "Secondary" is allowed for localnet. */
  role?: string;
  vlan?: { mode: 'Access'; access: { id: number } };
  mtu?: number;
  /** CIDR strings (at most one IPv4 and one IPv6). */
  subnets?: string[];
  /** Addresses inside subnets that OVN must not assign (e.g. the gateway). */
  excludeSubnets?: string[];
  /** Required as Disabled when there are no subnets. */
  ipam?: { mode: 'Enabled' | 'Disabled' };
  /** Fields written by Network VLAN 1.1.1 and earlier (rejected by the API). */
  vlanID?: number;
};

export type ClusterUserDefinedNetworkKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  spec?: {
    namespaceSelector?: {
      matchLabels?: Record<string, string>;
      matchExpressions?: Array<{
        key: string;
        operator: string;
        values?: string[];
      }>;
    };
    network?: {
      topology?: string;
      localnet?: CudnLocalNet;
      /** Key written by Network VLAN 1.1.1 and earlier. */
      localNet?: CudnLocalNet;
    };
  };
};

export type BridgeInfo = {
  name: string;
  type: 'linux-bridge' | 'ovs-bridge';
  nodes: string[];
  vlanId?: number;
};

export type OvnLocalnetInfo = {
  localnetName: string;
  bridgeName: string;
  nodes: string[];
};

export type VlanInventoryItem = {
  name: string;
  namespace: string;
  type: 'nad' | 'cudn';
  bridgeName?: string;
  vlanId?: number;
  physicalNetwork?: string;
};

export type NamespaceKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
};

const MANAGED_BY_LABEL = 'oct-network-vlan';

/** Labels on every NAD and CUDN this tool creates (inventory uses managed-by). */
export const OWNED_LABELS: Record<string, string> = {
  'app.kubernetes.io/managed-by': MANAGED_BY_LABEL,
  'communitytools.io/extension': 'oct-network-vlan',
};

/**
 * Discover linux-bridge type interfaces from NodeNetworkState resources.
 */
export function discoverLinuxBridges(nnsList: NodeNetworkStateKind[]): BridgeInfo[] {
  const bridgeMap = new Map<string, BridgeInfo>();

  for (const nns of nnsList) {
    const nodeName = nns.metadata.name;
    const interfaces = nns.status?.currentState?.interfaces || [];

    for (const iface of interfaces) {
      if (!iface.name) continue;
      const type = (iface.type || '').toLowerCase();
      if (type !== 'linux-bridge') continue;
      const existing = bridgeMap.get(iface.name);
      if (existing) {
        if (!existing.nodes.includes(nodeName)) {
          existing.nodes.push(nodeName);
        }
      } else {
        bridgeMap.set(iface.name, {
          name: iface.name,
          type: 'linux-bridge',
          nodes: [nodeName],
        });
      }
    }
  }

  return Array.from(bridgeMap.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Discover ovs-bridge type interfaces from NodeNetworkState resources.
 */
export function discoverOvsBridges(nnsList: NodeNetworkStateKind[]): BridgeInfo[] {
  const bridgeMap = new Map<string, BridgeInfo>();

  for (const nns of nnsList) {
    const nodeName = nns.metadata.name;
    const interfaces = nns.status?.currentState?.interfaces || [];

    for (const iface of interfaces) {
      if (!iface.name) continue;
      const type = (iface.type || '').toLowerCase();
      if (type !== 'ovs-bridge') continue;
      const existing = bridgeMap.get(iface.name);
      if (existing) {
        if (!existing.nodes.includes(nodeName)) {
          existing.nodes.push(nodeName);
        }
      } else {
        bridgeMap.set(iface.name, {
          name: iface.name,
          type: 'ovs-bridge',
          nodes: [nodeName],
        });
      }
    }
  }

  return Array.from(bridgeMap.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Discover OVN bridge-mappings from NodeNetworkConfigurationPolicy resources.
 */
export function discoverOvnLocalnets(nncps: NncpKind[]): OvnLocalnetInfo[] {
  const localnetMap = new Map<string, OvnLocalnetInfo>();

  for (const nncp of nncps) {
    const mappings = nncp.spec?.desiredState?.ovn?.['bridge-mappings'] || [];
    const nodeSelector = nncp.spec?.nodeSelector || {};
    const nodeHint = Object.values(nodeSelector).join(',') || nncp.metadata.name;

    for (const mapping of mappings) {
      if (!mapping.localnet || !mapping.bridge) continue;
      if (mapping.state === 'absent') continue;
      const existing = localnetMap.get(mapping.localnet);
      if (existing) {
        if (!existing.nodes.includes(nodeHint)) {
          existing.nodes.push(nodeHint);
        }
      } else {
        localnetMap.set(mapping.localnet, {
          localnetName: mapping.localnet,
          bridgeName: mapping.bridge,
          nodes: [nodeHint],
        });
      }
    }
  }

  return Array.from(localnetMap.values()).sort((a, b) =>
    a.localnetName.localeCompare(b.localnetName),
  );
}

/* ------------------------------------------------------------------ */
/*  MTU                                                                */
/* ------------------------------------------------------------------ */

export const MTU_MIN = 576;
export const MTU_JUMBO = 9000;
export const MTU_DEFAULT = 1500;
export const MTU_MAX = 9216;

const UPLINK_TYPES = new Set(['ethernet', 'bond', 'vlan']);

function portName(p: { name?: string } | string): string | undefined {
  return typeof p === 'string' ? p : p?.name;
}

/**
 * Largest MTU a network on this bridge can use: the smallest MTU of the
 * bridge's uplink ports (NICs, bonds, VLAN interfaces; not pod veths or OVS
 * internal ports) on every node that has the bridge. undefined when unknown.
 */
export function bridgeUplinkMtu(
  nnsList: NodeNetworkStateKind[],
  bridgeName: string,
): { limit?: number; lowNodes: string[] } {
  const perNode: Array<{ node: string; mtu: number }> = [];
  for (const nns of nnsList) {
    const interfaces = nns.status?.currentState?.interfaces || [];
    const bridge = interfaces.find(
      (i) => i.name === bridgeName && ['linux-bridge', 'ovs-bridge'].includes((i.type || '').toLowerCase()),
    );
    if (!bridge) continue;
    const ports = new Set((bridge.bridge?.port || []).map(portName).filter(Boolean));
    const mtus = interfaces
      .filter(
        (i) =>
          i.name && ports.has(i.name) && i.state !== 'ignore' &&
          UPLINK_TYPES.has((i.type || '').toLowerCase()) && typeof i.mtu === 'number' && i.mtu > 0,
      )
      .map((i) => i.mtu as number);
    if (mtus.length > 0) perNode.push({ node: nns.metadata.name, mtu: Math.min(...mtus) });
  }
  if (perNode.length === 0) return { limit: undefined, lowNodes: [] };
  const limit = Math.min(...perNode.map((p) => p.mtu));
  const lowNodes = limit < MTU_JUMBO ? perNode.filter((p) => p.mtu < MTU_JUMBO).map((p) => p.node).sort() : [];
  return { limit, lowNodes };
}

/** 9000 (jumbo frames) when the uplink allows it on every node, else the uplink's MTU. */
export function suggestMtu(limit?: number): number {
  if (!limit) return MTU_DEFAULT;
  return limit >= MTU_JUMBO ? MTU_JUMBO : limit;
}

/** Error text key (with values) when the MTU can't be used, else undefined. */
export function mtuProblem(
  mtu: number,
  limit: number | undefined,
): { key: string; values: Record<string, string> } | undefined {
  if (!Number.isInteger(mtu) || mtu < MTU_MIN || mtu > MTU_MAX) {
    return { key: 'MTU must be a whole number from {{min}} to {{max}}.', values: { min: String(MTU_MIN), max: String(MTU_MAX) } };
  }
  if (limit && mtu > limit) {
    return {
      key: 'MTU {{mtu}} is larger than the uplink MTU ({{limit}}); larger packets would be dropped. Use {{limit}} or less.',
      values: { mtu: String(mtu), limit: String(limit) },
    };
  }
  return undefined;
}

/** The uplink port carries `id`: as a trunk tag, the trunk's native VLAN, or its access VLAN. */
function vlanAllowed(vlan: BridgePortVlan | undefined, id: number): boolean {
  if (vlan?.mode === 'access') return vlan.tag === id;
  if (vlan?.mode !== 'trunk') return false;
  if (vlan['enable-native'] && vlan.tag === id) return true;
  return (vlan['trunk-tags'] || []).some((t) => {
    const r = t['id-range'];
    return t.id === id || (!!r && r.min !== undefined && r.max !== undefined && id >= r.min && id <= r.max);
  });
}

/**
 * The trunk kubernetes-nmstate adds to every Linux bridge port that has no
 * VLAN setting of its own (all VLANs 2-4094). It says nothing about what the
 * user meant the port to carry.
 */
export function isNmstateDefaultTrunk(vlan: BridgePortVlan | undefined): boolean {
  const tags = vlan?.['trunk-tags'] || [];
  const range = tags[0]?.['id-range'];
  return (
    vlan?.mode === 'trunk' && !vlan['enable-native'] && tags.length === 1 &&
    tags[0].id === undefined && range?.min === 2 && range?.max === 4094
  );
}

/**
 * Nodes where a VLAN ID on this Linux bridge would not work as meant.
 *
 * `doubleTagged`: an uplink port is itself a VLAN interface (for example
 * `enp2s0.300`, from "Tag VLAN before bridge") with no VLAN setting of its own
 * or only nmstate's default trunk. The interface adds its own tag, so frames
 * tagged with the VLAN ID leave the node double-tagged: the VLAN ID should
 * normally be left empty for that bridge. These nodes are not listed again
 * below.
 *
 * `nodes`: none of the bridge's uplink ports (NICs, bonds, VLAN interfaces;
 * not pod veths) carries the VLAN as an NMState trunk tag, a trunk's native
 * VLAN or an access port's VLAN. `filtering` is the subset where an uplink
 * port has an NMState VLAN setting, so the bridge filters VLANs and the VLAN
 * must be allowed there; on the others the bridge ignores the CNI `vlan`, so
 * pods and VMs land untagged on its native network.
 *
 * Nodes without the bridge or without an uplink port are skipped. The bridge
 * may be set up outside NMState, so this is for a warning only.
 */
export function nodesWithoutVlanTrunk(
  nnsList: NodeNetworkStateKind[],
  bridgeName: string,
  vlanId: number,
): { nodes: string[]; filtering: string[]; doubleTagged: string[] } {
  const nodes: string[] = [];
  const filtering: string[] = [];
  const doubleTagged: string[] = [];
  for (const nns of nnsList) {
    const interfaces = nns.status?.currentState?.interfaces || [];
    const bridge = interfaces.find((i) => i.name === bridgeName && (i.type || '').toLowerCase() === 'linux-bridge');
    if (!bridge) continue;
    const typeOf = (p: { name?: string } | string) =>
      (interfaces.find((i) => i.name === portName(p))?.type || '').toLowerCase();
    const uplinks = (bridge.bridge?.port || []).filter((p) => UPLINK_TYPES.has(typeOf(p)));
    const vlanOf = (p: (typeof uplinks)[number]) => (typeof p === 'string' ? undefined : p.vlan);
    const plainVlanUplink = uplinks.some(
      (p) => typeOf(p) === 'vlan' && (!vlanOf(p)?.mode || isNmstateDefaultTrunk(vlanOf(p))),
    );
    if (plainVlanUplink) {
      doubleTagged.push(nns.metadata.name);
    } else if (uplinks.length > 0 && !uplinks.some((p) => vlanAllowed(vlanOf(p), vlanId))) {
      nodes.push(nns.metadata.name);
      if (uplinks.some((p) => vlanOf(p)?.mode)) filtering.push(nns.metadata.name);
    }
  }
  return { nodes: nodes.sort(), filtering: filtering.sort(), doubleTagged: doubleTagged.sort() };
}

/**
 * VLAN ID typed in the form: undefined when empty (no VLAN, untagged), NaN
 * when it is not a plain whole number, including a leading zero such as
 * `0100` (shown as invalid).
 */
export function parseVlanId(text: string): number | undefined {
  const s = text.trim();
  if (!s) return undefined;
  return /^[1-9]\d*$/.test(s) ? Number(s) : NaN;
}

/**
 * How the uplink MTU compares with jumbo frames (any MTU above 1500):
 * 'full' at 9000 or more, 'partial' above 1500 but below 9000 (jumbo frames
 * up to the uplink MTU), 'none' at 1500 or less, 'unknown' when not reported.
 */
export function jumboSupport(limit: number | undefined): 'unknown' | 'full' | 'partial' | 'none' {
  if (!limit) return 'unknown';
  if (limit >= MTU_JUMBO) return 'full';
  return limit > MTU_DEFAULT ? 'partial' : 'none';
}

/** 802.1Q VLAN IDs usable on a port (0 and 4095 are reserved). */
export function isValidVlanId(id: number | undefined): boolean {
  return Number.isInteger(id) && (id as number) >= 1 && (id as number) <= 4094;
}

/**
 * Build a NetworkAttachmentDefinition for a Linux bridge VLAN.
 */
export function buildLinuxBridgeNad(opts: {
  name: string;
  namespace: string;
  bridgeName: string;
  macspoofchk: boolean;
  /** MTU of the pod/VM interfaces. Without it they get 1500. */
  mtu?: number;
  /**
   * VLAN tag for the pod/VM ports (CNI `vlan`). Without it they carry the
   * bridge's untagged traffic, which is right for a bridge that is already
   * on one VLAN (its uplink is a VLAN interface).
   */
  vlanId?: number;
  cniVersion?: string;
}): NetworkAttachmentDefinitionKind {
  const cniVersion = opts.cniVersion || '0.3.1';
  const config = JSON.stringify({
    cniVersion,
    name: opts.name,
    type: 'bridge',
    bridge: opts.bridgeName,
    macspoofchk: opts.macspoofchk,
    ...(opts.mtu && opts.mtu > 0 ? { mtu: opts.mtu } : {}),
    ...(opts.vlanId ? { vlan: opts.vlanId } : {}),
  });

  return {
    apiVersion: 'k8s.cni.cncf.io/v1',
    kind: 'NetworkAttachmentDefinition',
    metadata: {
      name: opts.name,
      namespace: opts.namespace,
      annotations: {
        'k8s.v1.cni.cncf.io/resourceName': `bridge.network.kubevirt.io/${opts.bridgeName}`,
      },
      labels: { ...OWNED_LABELS },
    },
    spec: {
      config,
    },
  };
}

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return undefined;
  return parts.reduce((n, p) => n * 256 + Number(p), 0);
}

/** True when ip is an IPv4 address inside the IPv4 CIDR. */
export function ipv4InCidr(ip: string, cidr: string): boolean {
  const [net, bits] = cidr.split('/');
  const a = ipv4ToInt(ip);
  const n = ipv4ToInt(net);
  const prefix = Number(bits);
  if (a === undefined || n === undefined || !(prefix >= 0 && prefix <= 32)) return false;
  const size = 2 ** (32 - prefix);
  return Math.floor(a / size) === Math.floor(n / size);
}

/**
 * Build a ClusterUserDefinedNetwork for an OVN localnet VLAN.
 */
export function buildOvnCudn(opts: {
  name: string;
  namespaceSelector: { matchLabels: Record<string, string> };
  physicalNetworkName: string;
  vlanID: number;
  mtu?: number;
  subnets?: Array<{ cidr: string; gateway?: string }>;
}): ClusterUserDefinedNetworkKind {
  const localnet: CudnLocalNet = {
    physicalNetworkName: opts.physicalNetworkName,
    role: 'Secondary',
    vlan: { mode: 'Access', access: { id: opts.vlanID } },
  };

  if (opts.mtu && opts.mtu > 0) {
    localnet.mtu = opts.mtu;
  }

  const subnets = (opts.subnets || []).filter((s) => s.cidr.trim());
  if (subnets.length > 0) {
    localnet.subnets = subnets.map((s) => s.cidr.trim());
    // Localnet has no gateway field: the gateway lives on the physical
    // network. Reserve its address so OVN IPAM never hands it out.
    const excluded = subnets
      .filter((s) => s.gateway && ipv4InCidr(s.gateway.trim(), s.cidr.trim()))
      .map((s) => `${(s.gateway as string).trim()}/32`);
    if (excluded.length > 0) localnet.excludeSubnets = excluded;
  } else {
    localnet.ipam = { mode: 'Disabled' };
  }

  return {
    apiVersion: 'k8s.ovn.org/v1',
    kind: 'ClusterUserDefinedNetwork',
    metadata: {
      name: opts.name,
      labels: { ...OWNED_LABELS },
    },
    spec: {
      namespaceSelector: opts.namespaceSelector,
      network: {
        topology: 'Localnet',
        localnet,
      },
    },
  };
}

/**
 * Parse NAD CNI config JSON to extract bridge name.
 */
function parseCniConfig(config: string | undefined): { bridge?: string; type?: string; vlan?: number } {
  if (!config) return {};
  try {
    const parsed = JSON.parse(config);
    return { bridge: parsed.bridge, type: parsed.type, vlan: typeof parsed.vlan === 'number' ? parsed.vlan : undefined };
  } catch {
    return {};
  }
}

/**
 * Namespaces a CUDN is available in, from its namespaceSelector. The CUDN
 * itself is cluster-scoped; OVN creates its NAD in each selected namespace.
 */
export function cudnNamespaces(cudn: ClusterUserDefinedNetworkKind): string {
  const sel = cudn.spec?.namespaceSelector;
  const names: string[] = [];
  const byName = sel?.matchLabels?.['kubernetes.io/metadata.name'];
  if (byName) names.push(byName);
  for (const e of sel?.matchExpressions || []) {
    if (e.key === 'kubernetes.io/metadata.name' && e.operator === 'In') names.push(...(e.values || []));
  }
  if (names.length > 0) return Array.from(new Set(names)).sort().join(', ');
  const labels = Object.entries(sel?.matchLabels || {}).map(([k, v]) => `${k}=${v}`);
  return labels.length > 0 ? `(namespaces with ${labels.join(', ')})` : '(all namespaces)';
}

/**
 * Combine NADs and CUDNs into a unified inventory list.
 */
export function listVlanInventory(
  nads: NetworkAttachmentDefinitionKind[],
  cudns: ClusterUserDefinedNetworkKind[],
): VlanInventoryItem[] {
  const items: VlanInventoryItem[] = [];

  for (const nad of nads) {
    const labels = nad.metadata.labels || {};
    if (labels['app.kubernetes.io/managed-by'] !== MANAGED_BY_LABEL) continue;
    if (isUdnGeneratedNad(nad)) continue;
    const cni = parseCniConfig(nad.spec?.config);
    items.push({
      name: nad.metadata.name,
      namespace: nad.metadata.namespace,
      type: 'nad',
      bridgeName: cni.bridge,
      vlanId: cni.vlan,
    });
  }

  for (const cudn of cudns) {
    const labels = cudn.metadata.labels || {};
    if (labels['app.kubernetes.io/managed-by'] !== MANAGED_BY_LABEL) continue;
    const localnet = cudn.spec?.network?.localnet || cudn.spec?.network?.localNet;
    items.push({
      name: cudn.metadata.name,
      namespace: cudnNamespaces(cudn),
      type: 'cudn',
      vlanId: localnet?.vlan?.access?.id ?? localnet?.vlanID,
      physicalNetwork: localnet?.physicalNetworkName,
    });
  }

  items.sort((a, b) => a.name.localeCompare(b.name));
  return items;
}

export function getK8sErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  const obj = err as {
    message?: string;
    json?: { message?: string; code?: number };
    status?: number;
  };
  return obj.json?.message || obj.message || String(err);
}

export function getK8sErrorCode(err: unknown): number | undefined {
  const obj = err as { json?: { code?: number }; status?: number; code?: number };
  return obj.json?.code ?? obj.status ?? obj.code;
}

export function isMissingCrdError(err: unknown): boolean {
  const code = getK8sErrorCode(err);
  if (code === 404) return true;
  const msg = getK8sErrorMessage(err).toLowerCase();
  return (
    msg.includes('could not find the requested resource') ||
    msg.includes('no matches for kind')
  );
}

export function isForbiddenError(err: unknown): boolean {
  const code = getK8sErrorCode(err);
  if (code === 403) return true;
  const msg = getK8sErrorMessage(err).toLowerCase();
  return msg.includes('forbidden') || msg.includes('cannot list resource');
}

/** Names of the watches whose error is a 403 (the user may not list them). */
export function forbiddenWatches(errors: Record<string, unknown>): string[] {
  return Object.entries(errors)
    .filter(([, err]) => Boolean(err) && isForbiddenError(err))
    .map(([name]) => name);
}

const NAME_MAX = 63;
const DNS1123_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

export function suggestNetworkName(
  networkType: VlanNetworkType,
  bridgeOrLocalnet: string,
  vlanId: number | undefined,
): string {
  const vlanPart = vlanId ? `vlan${vlanId}` : 'vlan';
  const suffix = networkType === 'linux-bridge' ? 'linux-br' : 'cudn';
  const base = bridgeOrLocalnet
    ? `${vlanPart}-${bridgeOrLocalnet.replace(/[^a-z0-9-]/gi, '-')}-${suffix}`
    : `${vlanPart}-${suffix}`;
  return (
    base.toLowerCase().replace(/--+/g, '-').replace(/^-+/, '').slice(0, NAME_MAX).replace(/-+$/, '') ||
    'vlan-network'
  );
}

/** Error text key when a typed namespace name is not a DNS-1123 label, else undefined. */
export function namespaceProblem(name: string): { key: string } | undefined {
  if (!name) return { key: 'Enter a namespace.' };
  if (name.length > NAME_MAX || !DNS1123_LABEL.test(name)) {
    return {
      key: 'A namespace name has at most 63 lower-case letters, digits and hyphens, starting and ending with a letter or digit.',
    };
  }
  return undefined;
}

/**
 * Error text key when name can't be used for a NAD or CUDN, else undefined.
 * Both must be DNS-1123 labels: OVN-Kubernetes also creates a NAD with the
 * CUDN's name in each selected namespace.
 */
export function networkNameProblem(name: string): { key: string } | undefined {
  if (!name) return { key: 'Enter a network name.' };
  if (name.length > NAME_MAX || !DNS1123_LABEL.test(name)) {
    return {
      key: 'Use at most 63 lower-case letters, digits and hyphens, starting and ending with a letter or digit.',
    };
  }
  return undefined;
}
