# Network VLAN (OpenShift Community Tools)

**Community project. Not officially supported by Red Hat.**

Standalone OpenShift Console plugin that creates VLAN networks from discovered Linux bridges and OVN localnets. Generates NetworkAttachmentDefinitions (NADs) for Linux bridge VLANs and ClusterUserDefinedNetworks (CUDNs) for OVN localnet VLANs.

- **Plugin ID:** `oct-network-vlan`
- **Version:** `1.2.1`
- **Image:** `quay.io/openshift-community-tools/oct-network-vlan:1.2.1-ocp4.22` and `:1.2.1-ocp4.21` (`<semver>-ocp<major.minor>`; always publish both minors)

Validated on OpenShift **4.22** (PatternFly 6). Open from **Community Tools → Network** after the storefront (`oct-storefront`) and this plugin are enabled.

## Features

- **Bridge Discovery:** Discovers linux-bridge and ovs-bridge interfaces from NMState NodeNetworkState resources.
- **OVN Localnet Discovery:** Reads OVN `bridge-mappings` from NodeNetworkConfigurationPolicy resources.
- **NAD Creation:** Generates NetworkAttachmentDefinitions with bridge CNI config for Linux bridge VLANs, with an optional VLAN ID (CNI `vlan`) for bridges that carry several VLANs. Leave it empty for a bridge that is already on one VLAN. The form warns when the bridge's uplink does not allow that VLAN (trunk tag, or access VLAN) on some node: without VLAN filtering, pods and VMs would land untagged on the bridge's native network; with it, the VLAN must be allowed on the uplink.
- **CUDN Creation:** Generates ClusterUserDefinedNetworks with localnet topology for OVN VLANs.
- **Inventory:** Lists and deletes NADs/CUDNs managed by this tool (label `app.kubernetes.io/managed-by: oct-network-vlan`).

The tool creates NADs and CUDNs for namespaces that already exist, with your own permissions; it does not create namespaces for them. Only the one-click NMState install creates more: the `openshift-nmstate` namespace, its OperatorGroup and Subscription, and the `NMState` instance. Every NAD and CUDN it creates is labelled `app.kubernetes.io/managed-by: oct-network-vlan` and `communitytools.io/extension: oct-network-vlan`. Names must be DNS-1123 labels (lower-case letters, digits and hyphens, at most 63 characters).

## Navigation

Route: `/community-tools/network/vlan`. Uses `useNavigate` from `react-router-dom-v5-compat`.

```bash
yarn install
yarn build
```

Deploy: edit the image in `deploy/install.yaml`, `oc apply -f deploy/install.yaml` (only when asked), then enable `oct-network-vlan` in `consoles.operator.openshift.io/cluster` `spec.plugins` (or use the storefront **Add** action).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): setup, `yarn verify`, testing on your own cluster, the project rules and what maintainers do at release.

Do **not** hardcode environment-specific values (VLAN IDs, CIDRs, bridge names, StorageClasses, hostnames). The UI reads live NMState and NNCPs; the user supplies the VLAN configuration. See the guide's rule ([8.6](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#86-no-environment-hardcoding)).

## NMState

The page needs the Kubernetes NMState operator. If it is not installed, the page offers a one-click install from the cluster's operator catalogs. It reuses an existing Subscription and OperatorGroup, so it also finishes an install started from OperatorHub.
