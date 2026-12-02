import { describe, expect, it } from 'vitest';
import {
  buildLinuxBridgeNad,
  buildOvnCudn,
  forbiddenWatches,
  isNmstateDefaultTrunk,
  isValidVlanId,
  jumboSupport,
  listVlanInventory,
  namespaceProblem,
  networkNameProblem,
  NodeNetworkStateKind,
  nodesWithoutVlanTrunk,
  parseVlanId,
  suggestNetworkName,
} from '../network-vlan';

const nadConfig = (vlanId?: number) =>
  JSON.parse(
    buildLinuxBridgeNad({ name: 'net1', namespace: 'ns1', bridgeName: 'br1', macspoofchk: false, mtu: 1500, vlanId })
      .spec?.config as string,
  );

describe('buildLinuxBridgeNad VLAN', () => {
  it('emits the CNI vlan field when a VLAN ID is set', () => {
    expect(nadConfig(100)).toMatchObject({ type: 'bridge', bridge: 'br1', vlan: 100, mtu: 1500 });
  });

  it('omits vlan when empty, for bridges already on one VLAN', () => {
    expect(nadConfig(undefined)).not.toHaveProperty('vlan');
  });

  it('shows the VLAN of a Linux bridge NAD in the inventory', () => {
    const nad = buildLinuxBridgeNad({ name: 'net1', namespace: 'ns1', bridgeName: 'br1', macspoofchk: false, vlanId: 42 });
    const untagged = buildLinuxBridgeNad({ name: 'net2', namespace: 'ns1', bridgeName: 'br1', macspoofchk: false });
    const items = listVlanInventory([nad, untagged], []);
    expect(items.map((i) => [i.name, i.vlanId])).toEqual([['net1', 42], ['net2', undefined]]);
  });
});

describe('isValidVlanId', () => {
  it('accepts 1-4094 only', () => {
    expect([1, 100, 4094].every(isValidVlanId)).toBe(true);
    expect([undefined, 0, 4095, -1, 1.5, NaN].some(isValidVlanId)).toBe(false);
  });
});

describe('labels', () => {
  const extension = { 'communitytools.io/extension': 'oct-network-vlan' };
  const managedBy = { 'app.kubernetes.io/managed-by': 'oct-network-vlan' };

  it('labels NADs with the extension and managed-by labels', () => {
    const nad = buildLinuxBridgeNad({ name: 'net1', namespace: 'ns1', bridgeName: 'br1', macspoofchk: false });
    expect(nad.metadata.labels).toEqual({ ...managedBy, ...extension });
  });

  it('labels CUDNs with the extension and managed-by labels', () => {
    const cudn = buildOvnCudn({
      name: 'net1',
      namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'ns1' } },
      physicalNetworkName: 'physnet-a',
      vlanID: 10,
    });
    expect(cudn.metadata.labels).toEqual({ ...managedBy, ...extension });
  });

  it('does not share the label object between resources', () => {
    const a = buildLinuxBridgeNad({ name: 'a', namespace: 'ns1', bridgeName: 'br1', macspoofchk: false });
    const b = buildLinuxBridgeNad({ name: 'b', namespace: 'ns1', bridgeName: 'br1', macspoofchk: false });
    expect(a.metadata.labels).not.toBe(b.metadata.labels);
  });
});

describe('networkNameProblem', () => {
  it('accepts DNS-1123 labels', () => {
    for (const name of ['a', 'vlan100-br1-linux-br', '0net', 'a'.repeat(63)]) {
      expect(networkNameProblem(name)).toBeUndefined();
    }
  });

  it('rejects empty, upper-case, dots, underscores, edge hyphens and long names', () => {
    for (const name of ['', 'Net1', 'net.1', 'net_1', '-net', 'net-', 'a b', 'a'.repeat(64)]) {
      expect(networkNameProblem(name)).toBeDefined();
    }
  });

  it('suggested names are always valid', () => {
    const long = `br-${'x'.repeat(80)}`;
    for (const [type, source, vlan] of [
      ['linux-bridge', 'br.ex_1', 100],
      ['ovn-localnet', 'Physnet-A', 4094],
      ['linux-bridge', long, undefined],
      ['ovn-localnet', `${'y'.repeat(56)}-z`, 7], // the 63-character cut ends on a hyphen
      ['linux-bridge', '', undefined],
    ] as const) {
      const name = suggestNetworkName(type, source, vlan);
      expect(networkNameProblem(name), name).toBeUndefined();
    }
  });
});

describe('nodesWithoutVlanTrunk', () => {
  const nns = (name: string, ports: unknown[], extra: unknown[] = []) => ({
    metadata: { name },
    status: { currentState: { interfaces: [
      { name: 'br1', type: 'linux-bridge', bridge: { port: ports } },
      { name: 'eno2', type: 'ethernet' },
      { name: 'veth1', type: 'veth' },
      ...extra,
    ] } },
  }) as NodeNetworkStateKind;
  const trunk = (vlan: Record<string, unknown>) => [{ name: 'eno2', vlan: { mode: 'trunk', ...vlan } }];

  it('flags nodes whose uplink does not trunk the VLAN (no VLAN filtering, or tag missing)', () => {
    const list = [
      nns('node1', [{ name: 'eno2' }, { name: 'veth1', vlan: { mode: 'access', tag: 100 } }]),
      nns('node2', trunk({ 'trunk-tags': [{ id: 100 }] })),
      nns('node3', trunk({ 'trunk-tags': [{ id: 200 }] })),
      nns('node4', ['eno2']),
    ];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100).nodes).toEqual(['node1', 'node3', 'node4']);
  });

  it('accepts ID ranges and the native VLAN of a trunk', () => {
    const list = [
      nns('node1', trunk({ 'trunk-tags': [{ 'id-range': { min: 200, max: 299 } }] })),
      nns('node2', trunk({ 'enable-native': true, tag: 250 })),
    ];
    expect(nodesWithoutVlanTrunk(list, 'br1', 250).nodes).toEqual([]);
    expect(nodesWithoutVlanTrunk(list, 'br1', 300).nodes).toEqual(['node1', 'node2']);
  });

  it('skips nodes without the bridge or without an uplink port, and other bridges', () => {
    const list = [
      nns('node1', [{ name: 'veth1' }]),
      { metadata: { name: 'node2' }, status: { currentState: { interfaces: [{ name: 'eno2', type: 'ethernet' }] } } },
      nns('node3', [{ name: 'eno2' }]),
    ] as NodeNetworkStateKind[];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100).nodes).toEqual(['node3']);
    expect(nodesWithoutVlanTrunk(list, 'br-other', 100).nodes).toEqual([]);
  });

  it('accepts an access-mode uplink in the same VLAN', () => {
    const access = (tag: number) => [{ name: 'eno2', vlan: { mode: 'access', tag } }];
    expect(nodesWithoutVlanTrunk([nns('node1', access(100))], 'br1', 100)).toEqual({ nodes: [], filtering: [], doubleTagged: [] });
    expect(nodesWithoutVlanTrunk([nns('node1', access(200))], 'br1', 100)).toEqual({ nodes: ['node1'], filtering: ['node1'], doubleTagged: [] });
  });

  it('tells nodes whose bridge filters VLANs from those without filtering', () => {
    const list = [
      nns('node1', trunk({ 'trunk-tags': [{ id: 200 }] })),
      nns('node2', [{ name: 'eno2' }, { name: 'veth1', vlan: { mode: 'access', tag: 100 } }]),
      nns('node3', ['eno2']),
    ];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100)).toEqual({ nodes: ['node1', 'node2', 'node3'], filtering: ['node1'], doubleTagged: [] });
  });

  it('counts a bond or VLAN interface as the uplink', () => {
    const list = [
      nns('node1', trunk({ 'trunk-tags': [{ id: 100 }] }).map((p) => ({ ...p, name: 'bond1' })), [{ name: 'bond1', type: 'bond' }]),
      nns('node2', [{ name: 'bond1' }], [{ name: 'bond1', type: 'bond' }]),
      nns('node3', [{ name: 'bond1.300', vlan: { mode: 'trunk', 'trunk-tags': [{ id: 200 }] } }], [{ name: 'bond1.300', type: 'vlan' }]),
    ];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100).nodes).toEqual(['node2', 'node3']);
  });

  const nmstateDefault = { mode: 'trunk', 'trunk-tags': [{ 'id-range': { min: 2, max: 4094 } }] };

  it('warns about double tagging when the uplink is a VLAN interface, even with nmstate\'s default trunk', () => {
    const vlanIf = [{ name: 'enp2s0.300', type: 'vlan' }];
    const list = [
      nns('node1', [{ name: 'enp2s0.300', vlan: nmstateDefault }], vlanIf),
      nns('node2', [{ name: 'enp2s0.300' }], vlanIf),
      nns('node3', trunk({ 'trunk-tags': [{ id: 100 }] })),
    ];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100)).toEqual({ nodes: [], filtering: [], doubleTagged: ['node1', 'node2'] });
    // VLAN 1 is outside the default trunk: still only the double-tag warning.
    expect(nodesWithoutVlanTrunk(list, 'br1', 1)).toEqual({ nodes: ['node3'], filtering: ['node3'], doubleTagged: ['node1', 'node2'] });
  });

  it('does not report double tagging for a VLAN interface uplink set up on purpose', () => {
    const vlanIf = [{ name: 'enp2s0.300', type: 'vlan' }];
    const list = [
      nns('node1', [{ name: 'enp2s0.300', vlan: { mode: 'access', tag: 100 } }], vlanIf),
      nns('node2', [{ name: 'enp2s0.300', vlan: { mode: 'trunk', 'trunk-tags': [{ id: 100 }] } }], vlanIf),
    ];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100)).toEqual({ nodes: [], filtering: [], doubleTagged: [] });
  });

  it('still warns about filtering with nmstate\'s default trunk on a NIC uplink', () => {
    const list = [nns('node1', trunk(nmstateDefault))];
    expect(nodesWithoutVlanTrunk(list, 'br1', 100)).toEqual({ nodes: [], filtering: [], doubleTagged: [] });
    expect(nodesWithoutVlanTrunk(list, 'br1', 1)).toEqual({ nodes: ['node1'], filtering: ['node1'], doubleTagged: [] });
  });

  it('recognises only nmstate\'s default trunk as the default', () => {
    expect(isNmstateDefaultTrunk(nmstateDefault)).toBe(true);
    expect(isNmstateDefaultTrunk({ ...nmstateDefault, 'enable-native': true, tag: 5 })).toBe(false);
    expect(isNmstateDefaultTrunk({ mode: 'trunk', 'trunk-tags': [{ 'id-range': { min: 2, max: 100 } }] })).toBe(false);
    expect(isNmstateDefaultTrunk({ mode: 'access', tag: 2 })).toBe(false);
    expect(isNmstateDefaultTrunk(undefined)).toBe(false);
  });
});

describe('parseVlanId', () => {
  it('treats an empty or cleared field as no VLAN, not 0', () => {
    expect(parseVlanId('')).toBeUndefined();
    expect(parseVlanId('   ')).toBeUndefined();
  });

  it('parses whole numbers and marks anything else invalid', () => {
    expect(parseVlanId(' 100 ')).toBe(100);
    for (const text of ['abc', '1.5', '-3', '1e3', '0100', '00', '0']) expect(parseVlanId(text)).toBeNaN();
  });
});

describe('jumboSupport', () => {
  it('treats any uplink MTU above 1500 as jumbo-capable', () => {
    expect(jumboSupport(undefined)).toBe('unknown');
    expect(jumboSupport(1500)).toBe('none');
    expect(jumboSupport(1400)).toBe('none');
    expect(jumboSupport(8900)).toBe('partial');
    expect(jumboSupport(1600)).toBe('partial');
    expect(jumboSupport(9000)).toBe('full');
    expect(jumboSupport(9216)).toBe('full');
  });
});

describe('forbiddenWatches', () => {
  it('names the watches that failed with 403, so the page can say so instead of spinning', () => {
    expect(
      forbiddenWatches({
        namespaces: { json: { code: 403, message: 'namespaces is forbidden' } },
        NetworkAttachmentDefinitions: { message: 'cannot list resource "network-attachment-definitions"' },
        ClusterUserDefinedNetworks: { json: { code: 500, message: 'boom' } },
        NodeNetworkStates: undefined,
      }),
    ).toEqual(['namespaces', 'NetworkAttachmentDefinitions']);
  });
});

describe('namespaceProblem', () => {
  it('accepts DNS-1123 labels typed in the namespace field', () => {
    for (const ns of ['default', 'team-a', '0ns', 'a'.repeat(63)]) expect(namespaceProblem(ns)).toBeUndefined();
  });

  it('rejects anything else', () => {
    for (const ns of ['', 'Team', 'team_a', 'team.a', '-a', 'a-', 'a'.repeat(64)]) expect(namespaceProblem(ns)).toBeDefined();
  });
});
