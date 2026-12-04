# Network VLAN — OCT extension

This is a **standalone ConsolePlugin** (`oct-network-vlan`). It is **OpenShift Community Tools (OCT)**, a **community project, not officially supported by Red Hat**. Do not describe it as official Red Hat software.

Do not add Community Tools category nav here. Users open this page from the storefront Network hub (**Open** / `/community-tools/network/vlan`).

## How this module fits OCT

This repository is an OCT extension. Build and release it as the guide says: **[Building an OCT extension](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md)** (oct-storefront `docs/extension-standard.md`). When this file and the guide disagree, the guide wins; fix this file. The exception: released identifiers (routes, proxy aliases, ports, Service and ServiceAccount names) stay as they are, even where they differ from the guide's conventions.

- **Shape:** plugin-only. The page does its work in the browser with the signed-in user's own permissions (console SDK); no backend, no companions.
- **Catalog entry:** oct-storefront `catalog/tools/oct-network-vlan.yaml`. After editing it, run `python3 scripts/gen-catalog.py` there; `catalog/community.yaml` is generated from the tool files and never edited by hand.
- **Current release model:** plugin-only rows (no manifest of their own). The storefront installs them from its bundled plugin manifest, `catalog/deploy/oct-network-vlan.yaml` (`deploy/install.yaml` here is the same file), and sets the row's image on the plugin Deployment. A release is the two image tags, the `v<x.y.z>` tag and a catalog pull request with two rows ([guide, 3.7](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#37-release-images-bundle-tag-catalog-pull-request)); in that pull request also bump the plugin image in `catalog/deploy/oct-network-vlan.yaml`, which `scripts/validate-catalog.sh` checks against the newest row. No storefront release is needed. A change to the manifests themselves (not only the image) changes that file, and reaches clusters only with a storefront release.

## Identifiers

| | Value |
| --- | --- |
| Plugin ID / ConsolePlugin / `package.json` `consolePlugin.name` | **`oct-network-vlan`** |
| Image | `quay.io/openshift-community-tools/oct-network-vlan:1.2.0-ocp4.22` (`<semver>-ocp<major.minor>`) |
| i18n | `plugin__oct-network-vlan` |

Display name is **Network VLAN**. No PVC or discovery sidecar.

**Current version:** `1.2.0` (package.json / consolePlugin.version).

**CUDN (OVN localnet) shape** (`k8s.ovn.org/v1`): `spec.network.topology: Localnet` (capital L), `spec.network.localnet` (lower-case key) with `physicalNetworkName`, `role: Secondary` (the only allowed role), `vlan: {mode: Access, access: {id}}`, `subnets` as CIDR strings, and `ipam: {mode: Disabled}` when there are no subnets. Localnet has no gateway field: the form's gateway is reserved with `excludeSubnets: [<gw>/32]` (must be inside the subnet). Validate changes with `oc create --dry-run=server`.

**NMState:** the page needs the Kubernetes NMState operator. If the `nodenetworkstates.nmstate.io` CRD is missing, it shows a one-click install (`src/components/NmstateSetup.tsx`, `src/utils/nmstate-install.ts`, kept byte-identical in bond, bridge, vlan and odf-macvlans: it reuses an existing `kubernetes-nmstate-operator` Subscription in any namespace; otherwise it creates a Subscription in `openshift-nmstate` whose catalog source and channel come from the package's PackageManifests in `openshift-marketplace` (listed with a `metadata.name` field selector and filtered by name, `redhat-operators` preferred when several catalogs carry it; `redhat-operators`/`stable` only when there is none). The Subscription's namespace gets an OperatorGroup (and, for a new install, the Namespace) only when it has none (not checked for a reused Subscription whose installed CSV has Succeeded); with more than one it stops at once with a message (TooManyOperatorGroups). Then the `NMState` instance), or **Finish NMState setup** when the operator is there but no NodeNetworkState is reported. The console SDK reports no error for a watch on a missing CRD, so detection is by the CRD itself.

## Architecture (short)

| Piece | Role |
| --- | --- |
| Console dynamic plugin (`src/`, `console-extensions.json`) | VLAN network creation route. Kubernetes API via Console SDK. |
| Plugin nginx container (`Containerfile`, `deploy/`) | Serves webpack `dist/`. ConsolePlugin **oct-network-vlan**. |

No sidecar. No PVC. All API calls go through the Console SDK proxy.

## Exposed modules

| Module | Route | Description |
| --- | --- | --- |
| `NetworkVlanPage` | `/community-tools/network/vlan` | Single-page form to discover bridges/localnets, create NADs and CUDNs, and manage inventory. |

## What this plugin owns

- Route `/community-tools/network/vlan`
- Bridge discovery from NodeNetworkState (linux-bridge, ovs-bridge)
- OVN localnet discovery from NNCP `ovn.bridge-mappings`
- Creating NetworkAttachmentDefinition (NAD) for Linux bridge VLANs
- Creating ClusterUserDefinedNetwork (CUDN) for OVN localnet VLANs
- Inventory and deletion (after a confirmation dialog) of NADs/CUDNs with label `app.kubernetes.io/managed-by: oct-network-vlan`
- Every NAD and CUDN it creates also carries `communitytools.io/extension: oct-network-vlan` (`OWNED_LABELS` in `src/utils/network-vlan.ts`). Names must be DNS-1123 labels (`networkNameProblem`), since OVN-Kubernetes also creates a NAD named after each CUDN. It doesn't create namespaces for networks (only the NMState install creates `openshift-nmstate`).

## K8s resources watched/created

| Resource | Scope | Purpose |
| --- | --- | --- |
| `NodeNetworkState` (nmstate.io/v1beta1) | cluster | Discover linux-bridge and ovs-bridge interfaces |
| `NodeNetworkConfigurationPolicy` (nmstate.io/v1) | cluster | Read OVN bridge-mappings for localnet discovery |
| `NetworkAttachmentDefinition` (k8s.cni.cncf.io/v1) | namespaced | Create and list Linux bridge NADs |
| `ClusterUserDefinedNetwork` (k8s.ovn.org/v1) | cluster | Create and list OVN localnet CUDNs |
| `Namespace` (v1) | cluster | Namespace picker for target namespace |

The page never waits forever on a list it may not read: a watch that fails counts as loaded. When the namespace or NAD list is forbidden (403, a user without cluster-wide list rights), a warning names the missing permission (`forbiddenWatches`), the rest of the page is shown, and without the namespace list the target namespace is typed in, and Create needs it to be a DNS-1123 label (`namespaceProblem`).

## Network types

### Linux Bridge VLAN
Creates a NAD with bridge CNI config pointing at a discovered linux-bridge. The NAD includes `bridge.network.kubevirt.io/<bridgeName>` resource annotation for KubeVirt compatibility. MAC spoof check is off by default. The VLAN ID is optional: when set, the CNI config gets `"vlan": <id>` (the bridge needs VLAN filtering, with the VLAN allowed on its uplink port); when empty, there is no `vlan` field and traffic stays untagged on the bridge, which is right for a bridge that is already on one VLAN. A bridge without VLAN filtering ignores the CNI `vlan`, so pods and VMs would land untagged on its native network: when a VLAN ID is set and, on some node, none of the bridge's uplink ports (ethernet/bond/vlan) allows that ID (`vlan.mode: trunk` with a `trunk-tags` id or id-range or the native `tag` with `enable-native`, or `vlan.mode: access` with that `tag`), the form shows a warning listing those nodes (`nodesWithoutVlanTrunk`). Nodes where an uplink port has a `vlan` setting (the bridge filters VLANs) get a separate warning that never suggests leaving the VLAN ID empty. kubernetes-nmstate gives every Linux bridge port a default trunk 2–4094 (`isNmstateDefaultTrunk`), so on its bridges these warnings fire only for VLAN 1. The case that matters most: when an uplink port is itself a VLAN interface (for example `enp2s0.300`, from Network Bridge's "Tag VLAN before bridge") with no VLAN setting or only that default trunk, a VLAN ID would leave the node double-tagged, so the form warns to leave it empty for that bridge (`doubleTagged`; those nodes get no other trunk warning). An access-mode or deliberately trunked VLAN-interface port is not reported. It only warns: the bridge may be set up outside NMState. The VLAN ID is a text field (`parseVlanId`): PatternFly's NumberInput turns an empty field into 0 on blur, and empty must stay "no VLAN". A leading zero (`0100`) is rejected, so the ID shown is the ID written.

### OVN Localnet VLAN
Creates a CUDN with `topology: localnet` pointing at a `physicalNetworkName` discovered from NNCP `ovn.bridge-mappings`. Requires a VLAN ID (1–4094). Supports MTU and optional subnets; the role is always `Secondary`.

**MTU:** both network types get an MTU (Linux bridge NAD: CNI `mtu`; localnet CUDN: `localnet.mtu`). `bridgeUplinkMtu()` reads the bridge's uplink ports (ethernet/bond/vlan, not pod veths or OVS internal ports; for localnet, the OVS bridge from its bridge-mapping) on every node; the form suggests 9000 when all are at 9000 or more, else the uplink MTU, and blocks values above it. Any uplink MTU above 1500 counts as jumbo-capable (`jumboSupport`): below 9000 the text says jumbo frames work up to that MTU; only at 1500 or less does it say jumbo frames are not available. Without an MTU, pod and VM interfaces on a Linux bridge NAD get 1500, and one 1500 veth also lowers the bridge's own MTU on that node.

## OpenShift and extension versions

Two axes in the catalog: git tag **`v1.x.x`** (semver) and optional branch **`ocp-X.Y`** when PatternFly or APIs diverge. Image tags **always** `<semver>-ocp<major.minor>` (e.g. `1.0.0-ocp4.22`). **Always publish both** OpenShift minor tags.

- Git: `main` tracks the newest supported minor (currently **4.22**).
- Images: `oct-network-vlan:1.2.0-ocp4.22` and `:1.2.0-ocp4.21`.
- PatternFly 6 on 4.22; do not mix PF majors on one branch.

## Navigation (React Router v6 via v5-compat)

Uses `useNavigate` from `react-router-dom-v5-compat` (^6.30.0). Breadcrumb and "Back to Network" navigate to `/community-tools/network`. Route registered at `/community-tools/network/vlan` via `console-extensions.json`.

## Storefront registration

Catalog pull request against oct-storefront `catalog/tools/oct-network-vlan.yaml`, then `python3 scripts/gen-catalog.py` (`source: community`, `category: network`, `spec.git: https://github.com/openshift-community-tools/oct-network-vlan`, `spec.versions[]` with `version`, `channel`, `openshift`, combined `image` and `gitRef`). `spec.href` must stay `/community-tools/network/vlan` unless `console-extensions.json` changes.

## Add must go Ready

Storefront **Add** can succeed while the plugin never becomes Ready (**Open** 404s). Follow **oct-storefront** `docs/extension-standard.md`: catalog `versions[].image` must be the **combined** tag, **exist**, and be **public**; confirm the plugin Deployment is Running. This plugin has no PVC or sidecar.

## PatternFly 6

No PatternFly CSS imports. CSS prefix `netvlan-`.

## No environment-specific hardcoding

Never bake in lab networks, StorageClasses, hostnames, or similar. Bridges, localnets, and VLAN IDs come from the user's form and live cluster state. See `.cursor/rules/oct-no-env-hardcoding.mdc`.

## Verify

```bash
yarn install
yarn verify   # ts-check, check-i18n, check-repo, test (vitest), build (same as CI)
```

`yarn check-i18n --fix` adds missing translation keys. Contributor workflow and the maintainer-only release steps: [CONTRIBUTING.md](CONTRIBUTING.md).
