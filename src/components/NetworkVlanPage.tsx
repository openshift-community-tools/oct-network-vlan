import {
  K8sResourceCommon,
  DocumentTitle,
  ListPageHeader,
  k8sCreate,
  k8sDelete,
  useK8sWatchResource,
} from '@openshift-console/dynamic-plugin-sdk';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom-v5-compat';
import {
  ActionGroup,
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Bullseye,
  Button,
  Card,
  CardBody,
  CardTitle,
  Checkbox,
  CodeBlock,
  CodeBlockCode,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  EmptyState,
  EmptyStateBody,
  Form,
  FormGroup,
  FormHelperText,
  HelperText,
  HelperTextItem,
  MenuToggle,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  NumberInput,
  PageSection,
  Select,
  SelectList,
  SelectOption,
  Spinner,
  Stack,
  StackItem,
  TextInput,
  Title,
  ToggleGroup,
  ToggleGroupItem,
} from '@patternfly/react-core';
import { Table, Thead, Tr, Th, Tbody, Td } from '@patternfly/react-table';
import { NetworkIcon, ExclamationCircleIcon, TrashIcon } from '@patternfly/react-icons';
import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  NodeNetworkStateModel,
  NodeNetworkConfigurationPolicyModel,
  NetworkAttachmentDefinitionModel,
  ClusterUserDefinedNetworkModel,
  NamespaceModel,
} from '../utils/k8s-resources';
import {
  BridgeInfo,
  ClusterUserDefinedNetworkKind,
  NetworkAttachmentDefinitionKind,
  NncpKind,
  NodeNetworkStateKind,
  OvnLocalnetInfo,
  VlanInventoryItem,
  VlanNetworkType,
  NamespaceKind,
  buildLinuxBridgeNad,
  buildOvnCudn,
  bridgeUplinkMtu,
  discoverLinuxBridges,
  MTU_MAX,
  MTU_MIN,
  mtuProblem,
  namespaceProblem,
  suggestMtu,
  discoverOvnLocalnets,
  forbiddenWatches,
  getK8sErrorMessage,
  isForbiddenError,
  isMissingCrdError,
  isValidVlanId,
  jumboSupport,
  listVlanInventory,
  networkNameProblem,
  nodesWithoutVlanTrunk,
  parseVlanId,
  suggestNetworkName,
} from '../utils/network-vlan';
import { toYaml } from '../utils/yaml';
import dashboardLogger from '../utils/logger';
import CommunityDisclaimer from './CommunityDisclaimer';
import NmstateSetup, { useNmstateMissing } from './NmstateSetup';

import './network-vlan.css';

const LOG_ACTION = 'NETWORK_VLAN';

const NetworkVlanPage: FC = () => {
  const { t } = useTranslation('plugin__oct-network-vlan');
  const navigate = useNavigate();

  /* ---- K8s watches ---- */
  const [nnsList, nnsLoaded, nnsError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NodeNetworkStateModel.apiGroup,
      version: NodeNetworkStateModel.apiVersion,
      kind: NodeNetworkStateModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [nncpList, , nncpError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NodeNetworkConfigurationPolicyModel.apiGroup,
      version: NodeNetworkConfigurationPolicyModel.apiVersion,
      kind: NodeNetworkConfigurationPolicyModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [nadList, nadsLoaded, nadError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NetworkAttachmentDefinitionModel.apiGroup,
      version: NetworkAttachmentDefinitionModel.apiVersion,
      kind: NetworkAttachmentDefinitionModel.kind,
    },
    isList: true,
    namespaced: true,
  });

  const [cudnList, cudnsLoaded, cudnError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: ClusterUserDefinedNetworkModel.apiGroup,
      version: ClusterUserDefinedNetworkModel.apiVersion,
      kind: ClusterUserDefinedNetworkModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [nsList, nsLoaded, nsError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: '',
      version: NamespaceModel.apiVersion,
      kind: NamespaceModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  /* ---- Derived data ---- */
  const nns = useMemo(() => (nnsList as NodeNetworkStateKind[]) || [], [nnsList]);
  const nncps = useMemo(() => (nncpList as NncpKind[]) || [], [nncpList]);
  const nads = useMemo(
    () => (nadList as unknown as NetworkAttachmentDefinitionKind[]) || [],
    [nadList],
  );
  const cudns = useMemo(
    () => (cudnList as unknown as ClusterUserDefinedNetworkKind[]) || [],
    [cudnList],
  );
  const namespaces = useMemo(
    () => ((nsList as unknown as NamespaceKind[]) || []).map((ns) => ns.metadata.name).sort(),
    [nsList],
  );

  const linuxBridges = useMemo(() => discoverLinuxBridges(nns), [nns]);
  const ovnLocalnets = useMemo(() => discoverOvnLocalnets(nncps), [nncps]);
  const inventory = useMemo(() => listVlanInventory(nads, cudns), [nads, cudns]);

  /* ---- Form state ---- */
  const [networkType, setNetworkType] = useState<VlanNetworkType>('linux-bridge');
  const [selectedBridge, setSelectedBridge] = useState('');
  const [selectedLocalnet, setSelectedLocalnet] = useState('');
  /** VLAN ID as typed: empty means no VLAN (untagged) on a Linux bridge. */
  const [vlanText, setVlanText] = useState('');
  const vlanId = parseVlanId(vlanText);
  const [targetNamespace, setTargetNamespace] = useState('');
  const [networkName, setNetworkName] = useState('');
  /** True once the user typed a name; clearing the field hands it back to the suggestion. */
  const nameTouched = useRef(false);
  const [macspoofchk, setMacspoofchk] = useState(false);
  /** undefined: use the MTU suggested for the selected bridge/localnet. */
  const [mtuOverride, setMtuOverride] = useState<number | undefined>(undefined);
  // Localnet networks are always secondary (the only role the API allows).
  const role = 'Secondary';
  const [subnetCidr, setSubnetCidr] = useState('');
  const [subnetGateway, setSubnetGateway] = useState('');
  const [nsSelectOpen, setNsSelectOpen] = useState(false);
  const [bridgeSelectOpen, setBridgeSelectOpen] = useState(false);
  const [localnetSelectOpen, setLocalnetSelectOpen] = useState(false);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** The network the delete confirmation is open for. */
  const [deleteTarget, setDeleteTarget] = useState<VlanInventoryItem | null>(null);

  /* ---- Auto-suggest network name ---- */
  useEffect(() => {
    if (nameTouched.current) return;
    const source = networkType === 'linux-bridge' ? selectedBridge : selectedLocalnet;
    const suggested = suggestNetworkName(networkType, source, vlanId);
    setNetworkName(suggested);
  }, [networkType, selectedBridge, selectedLocalnet, vlanId]);

  /* ---- MTU ---- */
  const mtuBridge = networkType === 'linux-bridge'
    ? selectedBridge
    : ovnLocalnets.find((ln) => ln.localnetName === selectedLocalnet)?.bridgeName || '';
  const uplinkMtu = useMemo(
    () => (mtuBridge ? bridgeUplinkMtu(nns, mtuBridge) : { limit: undefined, lowNodes: [] as string[] }),
    [nns, mtuBridge],
  );
  const suggestedMtu = suggestMtu(uplinkMtu.limit);
  const mtu = mtuOverride ?? suggestedMtu;
  const mtuIssue = mtuProblem(mtu, uplinkMtu.limit);
  useEffect(() => setMtuOverride(undefined), [mtuBridge, networkType]);

  /* ---- VLAN on a Linux bridge: warn where the uplink does not trunk it ---- */
  const untrunked = useMemo(
    () => (networkType === 'linux-bridge' && selectedBridge && isValidVlanId(vlanId)
      ? nodesWithoutVlanTrunk(nns, selectedBridge, vlanId as number)
      : { nodes: [], filtering: [], doubleTagged: [] }),
    [networkType, selectedBridge, vlanId, nns],
  );
  // Leaving the VLAN ID empty only helps on a bridge without VLAN filtering.
  const untrunkedPlain = untrunked.nodes.filter((n) => !untrunked.filtering.includes(n));

  /* ---- Reset form fields when switching network type ---- */
  useEffect(() => {
    setSelectedBridge('');
    setSelectedLocalnet('');
    setVlanText('');
    setTargetNamespace('');
    setCreateError(null);
    setCreateSuccess(null);
  }, [networkType]);

  /* ---- Navigation ---- */
  const goNetworkHub = useCallback(() => {
    navigate('/community-tools/network');
  }, [navigate]);

  /* ---- Create handler ---- */
  const handleCreate = useCallback(async () => {
    setCreating(true);
    setCreateError(null);
    setCreateSuccess(null);

    try {
      if (networkType === 'linux-bridge') {
        const nad = buildLinuxBridgeNad({
          name: networkName.trim(),
          namespace: targetNamespace,
          bridgeName: selectedBridge,
          macspoofchk,
          mtu,
          vlanId,
        });
        dashboardLogger.info(
          LOG_ACTION,
          'Creating NAD',
          `name=${nad.metadata.name} ns=${nad.metadata.namespace} bridge=${selectedBridge} vlan=${vlanId ?? 'none'}`,
        );
        await k8sCreate({
          model: NetworkAttachmentDefinitionModel,
          data: nad as unknown as K8sResourceCommon,
          ns: targetNamespace,
        });
        setCreateSuccess(t('Created NAD {{name}} in {{namespace}}', {
          name: networkName.trim(),
          namespace: targetNamespace,
        }));
      } else {
        const subnets = subnetCidr.trim()
          ? [{ cidr: subnetCidr.trim(), gateway: subnetGateway.trim() || undefined }]
          : undefined;
        const cudn = buildOvnCudn({
          name: networkName.trim(),
          namespaceSelector: {
            matchLabels: { 'kubernetes.io/metadata.name': targetNamespace },
          },
          physicalNetworkName: selectedLocalnet,
          vlanID: vlanId || 0,
          mtu: mtu > 0 ? mtu : undefined,
          subnets,
        });
        dashboardLogger.info(
          LOG_ACTION,
          'Creating CUDN',
          `name=${cudn.metadata.name} localnet=${selectedLocalnet} vlanID=${vlanId}`,
        );
        await k8sCreate({
          model: ClusterUserDefinedNetworkModel,
          data: cudn as unknown as K8sResourceCommon,
        });
        setCreateSuccess(t('Created CUDN {{name}} for namespace {{namespace}}', {
          name: networkName.trim(),
          namespace: targetNamespace,
        }));
      }
      dashboardLogger.info(LOG_ACTION, 'Create succeeded', networkName.trim());
    } catch (err) {
      const msg = getK8sErrorMessage(err);
      dashboardLogger.error(LOG_ACTION, 'Create failed', msg);
      setCreateError(msg);
    } finally {
      setCreating(false);
    }
  }, [
    networkType, networkName, targetNamespace, selectedBridge, selectedLocalnet,
    vlanId, macspoofchk, mtu, role, subnetCidr, subnetGateway, t,
  ]);

  /* ---- Delete handler ---- */
  const handleDelete = useCallback(
    async (item: VlanInventoryItem) => {
      setDeleting(item.name);
      setDeleteError(null);
      try {
        if (item.type === 'nad') {
          dashboardLogger.info(LOG_ACTION, 'Deleting NAD', `${item.namespace}/${item.name}`);
          await k8sDelete({
            model: NetworkAttachmentDefinitionModel,
            resource: {
              apiVersion: 'k8s.cni.cncf.io/v1',
              kind: 'NetworkAttachmentDefinition',
              metadata: { name: item.name, namespace: item.namespace },
            },
          });
        } else {
          dashboardLogger.info(LOG_ACTION, 'Deleting CUDN', item.name);
          await k8sDelete({
            model: ClusterUserDefinedNetworkModel,
            resource: {
              apiVersion: 'k8s.ovn.org/v1',
              kind: 'ClusterUserDefinedNetwork',
              metadata: { name: item.name },
            },
          });
        }
        dashboardLogger.info(LOG_ACTION, 'Delete succeeded', item.name);
        setDeleteTarget(null);
      } catch (err) {
        const msg = getK8sErrorMessage(err);
        dashboardLogger.error(LOG_ACTION, 'Delete failed', msg);
        setDeleteError(msg);
      } finally {
        setDeleting(null);
      }
    },
    [],
  );

  /* ---- Create another ---- */
  const handleCreateAnother = useCallback(() => {
    setCreateSuccess(null);
    setCreateError(null);
    nameTouched.current = false;
    setNetworkName(suggestNetworkName(networkType, '', undefined));
    setTargetNamespace('');
    setVlanText('');
    setSelectedBridge('');
    setSelectedLocalnet('');
  }, [networkType]);

  /* ---- Validation ---- */
  const nameIssue = networkNameProblem(networkName.trim());
  const namespaceIssue = targetNamespace ? namespaceProblem(targetNamespace) : undefined;
  const canCreate = useMemo(() => {
    if (nameIssue) return false;
    if (!targetNamespace || namespaceIssue) return false;
    if (networkType === 'linux-bridge') {
      if (!selectedBridge) return false;
      // Optional for a Linux bridge: empty uses the bridge's untagged traffic.
      if (vlanId !== undefined && !isValidVlanId(vlanId)) return false;
    } else {
      if (!selectedLocalnet) return false;
      if (!isValidVlanId(vlanId)) return false;
    }
    if (mtuIssue) return false;
    return true;
  }, [networkType, nameIssue, namespaceIssue, targetNamespace, selectedBridge, selectedLocalnet, vlanId, mtuIssue]);

  /* ---- Preview ---- */
  const previewContent = useMemo(() => {
    if (!canCreate) return '';
    if (networkType === 'linux-bridge') {
      const nad = buildLinuxBridgeNad({
        name: networkName.trim(),
        namespace: targetNamespace,
        bridgeName: selectedBridge,
        macspoofchk,
        mtu,
        vlanId,
      });
      return toYaml({
        apiVersion: nad.apiVersion,
        kind: nad.kind,
        metadata: nad.metadata,
        spec: { config: nad.spec?.config },
      } as Record<string, unknown>);
    }
    const subnets = subnetCidr.trim()
      ? [{ cidr: subnetCidr.trim(), gateway: subnetGateway.trim() || undefined }]
      : undefined;
    const cudn = buildOvnCudn({
      name: networkName.trim(),
      namespaceSelector: {
        matchLabels: { 'kubernetes.io/metadata.name': targetNamespace },
      },
      physicalNetworkName: selectedLocalnet,
      vlanID: vlanId || 0,
      mtu: mtu > 0 ? mtu : undefined,
      subnets,
    });
    return toYaml(cudn as unknown as Record<string, unknown>);
  }, [
    canCreate, networkType, networkName, targetNamespace, selectedBridge,
    selectedLocalnet, vlanId, macspoofchk, mtu, role, subnetCidr, subnetGateway,
  ]);

  /* ---- Loading ---- */
  const nmstateMissing = useNmstateMissing();
  const ready = (nnsLoaded || Boolean(nnsError) || nmstateMissing) && (nadsLoaded || Boolean(nadError)) &&
    (cudnsLoaded || Boolean(cudnError)) && (nsLoaded || Boolean(nsError));
  // Users without cluster-wide list rights get a 403 here: say so and show the rest.
  const forbiddenLists = forbiddenWatches({ namespaces: nsError, NetworkAttachmentDefinitions: nadError });

  if (!ready) {
    return (
      <PageSection>
        <Bullseye>
          <Spinner size="xl" />
        </Bullseye>
      </PageSection>
    );
  }

  /* ---- Discovery errors ---- */
  const renderDiscoveryError = (): React.ReactNode => {
    if (nmstateMissing || (nnsError && isMissingCrdError(nnsError))) {
      return <NmstateSetup missing />;
    }
    if (nnsError && isForbiddenError(nnsError)) {
      return (
        <EmptyState
          titleText={t('You do not have permission to list NodeNetworkState resources.')}
          icon={ExclamationCircleIcon}
          headingLevel="h2"
        >
          <EmptyStateBody>{getK8sErrorMessage(nnsError)}</EmptyStateBody>
        </EmptyState>
      );
    }
    if (nnsError) {
      return (
        <Alert variant="danger" title={t('Failed to load NodeNetworkState')} isInline>
          {getK8sErrorMessage(nnsError)}
        </Alert>
      );
    }
    return null;
  };

  const discoveryError = renderDiscoveryError();

  return (
    <>
      <DocumentTitle>{t('Network VLAN')}</DocumentTitle>

      <PageSection type="breadcrumb">
        <Breadcrumb>
          <BreadcrumbItem
            component="a"
            onClick={(e) => {
              e.preventDefault();
              goNetworkHub();
            }}
          >
            {t('Network')}
          </BreadcrumbItem>
          <BreadcrumbItem isActive>{t('Network VLAN')}</BreadcrumbItem>
        </Breadcrumb>
      </PageSection>

      <ListPageHeader title={t('Network VLAN')} />

      <PageSection>
        <Stack hasGutter>
          <StackItem>
            <CommunityDisclaimer />
          </StackItem>

          <StackItem>
            <p className="netvlan-lead">
              {t('Create VLAN networks from discovered Linux bridges or OVN localnets. Generates NetworkAttachmentDefinitions (NADs) for Linux bridges or ClusterUserDefinedNetworks (CUDNs) for OVN localnet topology.')}
            </p>
          </StackItem>

          {discoveryError && <StackItem>{discoveryError}</StackItem>}

          {nncpError && (
            <StackItem>
              <Alert variant="warning" title={t('Could not list NodeNetworkConfigurationPolicies')} isInline>
                {t('OVN bridge-mapping discovery may be incomplete.')} {getK8sErrorMessage(nncpError)}
              </Alert>
            </StackItem>
          )}

          {forbiddenLists.length > 0 && (
            <StackItem>
              <Alert
                variant="warning"
                title={t('You need permission to list namespaces and NetworkAttachmentDefinitions across the cluster to see everything on this page.')}
                isInline
              >
                {t('Not allowed to list: {{resources}}.', { resources: forbiddenLists.join(', ') })}{' '}
                {nadError && isForbiddenError(nadError) && t('Existing Linux bridge networks are not shown.')}{' '}
                {nsError && isForbiddenError(nsError) && t('Type the target namespace instead of picking it.')}
              </Alert>
            </StackItem>
          )}

          {nadError && !isForbiddenError(nadError) && (
            <StackItem>
              <Alert variant="warning" title={t('Could not list NetworkAttachmentDefinitions')} isInline>
                {getK8sErrorMessage(nadError)}
              </Alert>
            </StackItem>
          )}

          {nsError && !isForbiddenError(nsError) && (
            <StackItem>
              <Alert variant="warning" title={t('Could not list namespaces')} isInline>
                {t('Type the target namespace instead of picking it.')} {getK8sErrorMessage(nsError)}
              </Alert>
            </StackItem>
          )}

          {cudnError && (
            <StackItem>
              <Alert variant="warning" title={t('Could not list ClusterUserDefinedNetworks')} isInline>
                {getK8sErrorMessage(cudnError)}
              </Alert>
            </StackItem>
          )}

          {/* Section A: Existing VLAN Networks */}
          <StackItem>
            <Card>
              <CardTitle>
                <Title headingLevel="h2">{t('Existing VLAN Networks')}</Title>
              </CardTitle>
              <CardBody>
                {inventory.length === 0 ? (
                  <EmptyState
                    titleText={t('No VLAN networks found')}
                    icon={NetworkIcon}
                    headingLevel="h3"
                  >
                    <EmptyStateBody>
                      {t('No NADs or CUDNs managed by this tool were found. Create one below.')}
                    </EmptyStateBody>
                  </EmptyState>
                ) : (
                  <Stack hasGutter>
                    <StackItem>
                      <div className="netvlan-table-wrap">
                        <Table aria-label={t('Existing VLAN Networks')} variant="compact">
                          <Thead>
                            <Tr>
                              <Th>{t('Name')}</Th>
                              <Th>{t('Namespace')}</Th>
                              <Th>{t('Type')}</Th>
                              <Th>{t('Bridge / Localnet')}</Th>
                              <Th>{t('VLAN ID')}</Th>
                              <Th screenReaderText={t('Actions')} />
                            </Tr>
                          </Thead>
                          <Tbody>
                            {inventory.map((item) => (
                              <Tr key={`${item.type}-${item.namespace}-${item.name}`}>
                                <Td dataLabel={t('Name')}>{item.name}</Td>
                                <Td dataLabel={t('Namespace')}>{item.namespace}</Td>
                                <Td dataLabel={t('Type')}>
                                  {item.type === 'nad'
                                    ? t('Linux Bridge NAD')
                                    : t('OVN Localnet CUDN')}
                                </Td>
                                <Td dataLabel={t('Bridge / Localnet')}>
                                  {item.bridgeName || item.physicalNetwork || '—'}
                                </Td>
                                <Td dataLabel={t('VLAN ID')}>
                                  {item.vlanId !== undefined ? String(item.vlanId) : '—'}
                                </Td>
                                <Td isActionCell>
                                  <Button
                                    variant="plain"
                                    aria-label={t('Delete {{name}}', { name: item.name })}
                                    onClick={() => {
                                      setDeleteError(null);
                                      setDeleteTarget(item);
                                    }}
                                    isDisabled={deleting === item.name}
                                    isLoading={deleting === item.name}
                                    icon={<TrashIcon />}
                                  />
                                </Td>
                              </Tr>
                            ))}
                          </Tbody>
                        </Table>
                      </div>
                    </StackItem>
                  </Stack>
                )}
              </CardBody>
            </Card>
          </StackItem>

          {/* Section B: Create VLAN Network */}
          {!discoveryError && (
            <StackItem>
              <Card>
                <CardTitle>
                  <Title headingLevel="h2">{t('Create VLAN Network')}</Title>
                </CardTitle>
                <CardBody>
                  <Form>
                    <FormGroup label={t('Network Type')} fieldId="netvlan-type" isRequired>
                      <ToggleGroup aria-label={t('Network Type')}>
                        <ToggleGroupItem
                          text={t('Linux Bridge VLAN')}
                          buttonId="netvlan-type-linux"
                          isSelected={networkType === 'linux-bridge'}
                          onChange={() => setNetworkType('linux-bridge')}
                        />
                        <ToggleGroupItem
                          text={t('OVN Localnet VLAN')}
                          buttonId="netvlan-type-ovn"
                          isSelected={networkType === 'ovn-localnet'}
                          onChange={() => setNetworkType('ovn-localnet')}
                        />
                      </ToggleGroup>
                    </FormGroup>

                    {/* Linux Bridge fields */}
                    {networkType === 'linux-bridge' && (
                      <>
                        <FormGroup label={t('Bridge')} fieldId="netvlan-bridge" isRequired>
                          <Select
                            id="netvlan-bridge"
                            isOpen={bridgeSelectOpen}
                            onOpenChange={setBridgeSelectOpen}
                            onSelect={(_e, value) => {
                              setSelectedBridge(value as string);
                              setBridgeSelectOpen(false);
                            }}
                            selected={selectedBridge}
                            toggle={(toggleRef) => (
                              <MenuToggle
                                ref={toggleRef}
                                onClick={() => setBridgeSelectOpen(!bridgeSelectOpen)}
                                isExpanded={bridgeSelectOpen}
                                style={{ width: '100%' }}
                              >
                                {selectedBridge || t('Select a bridge')}
                              </MenuToggle>
                            )}
                          >
                            <SelectList>
                              {linuxBridges.map((br: BridgeInfo) => (
                                <SelectOption
                                  key={br.name}
                                  value={br.name}
                                  description={t('{{count}} nodes', { count: br.nodes.length })}
                                >
                                  {br.name}
                                </SelectOption>
                              ))}
                              {linuxBridges.length === 0 && (
                                <SelectOption isDisabled value="">
                                  {t('No Linux bridges found')}
                                </SelectOption>
                              )}
                            </SelectList>
                          </Select>
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>
                                {t('Select a discovered Linux bridge from NodeNetworkState.')}
                              </HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </FormGroup>

                        <FormGroup label={t('MAC Spoof Check')} fieldId="netvlan-macspoofchk">
                          <Checkbox
                            id="netvlan-macspoofchk"
                            label={t('Enable MAC spoof checking')}
                            isChecked={macspoofchk}
                            onChange={(_e, checked) => setMacspoofchk(checked)}
                          />
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>
                                {t('Disable for KubeVirt VM compatibility (default off).')}
                              </HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </FormGroup>
                      </>
                    )}

                    {/* OVN Localnet fields */}
                    {networkType === 'ovn-localnet' && (
                      <>
                        <FormGroup label={t('Physical Network / Localnet')} fieldId="netvlan-localnet" isRequired>
                          <Select
                            id="netvlan-localnet"
                            isOpen={localnetSelectOpen}
                            onOpenChange={setLocalnetSelectOpen}
                            onSelect={(_e, value) => {
                              setSelectedLocalnet(value as string);
                              setLocalnetSelectOpen(false);
                            }}
                            selected={selectedLocalnet}
                            toggle={(toggleRef) => (
                              <MenuToggle
                                ref={toggleRef}
                                onClick={() => setLocalnetSelectOpen(!localnetSelectOpen)}
                                isExpanded={localnetSelectOpen}
                                style={{ width: '100%' }}
                              >
                                {selectedLocalnet || t('Select a localnet')}
                              </MenuToggle>
                            )}
                          >
                            <SelectList>
                              {ovnLocalnets.map((ln: OvnLocalnetInfo) => (
                                <SelectOption
                                  key={ln.localnetName}
                                  value={ln.localnetName}
                                  description={`${t('Bridge')}: ${ln.bridgeName}`}
                                >
                                  {ln.localnetName}
                                </SelectOption>
                              ))}
                              {ovnLocalnets.length === 0 && (
                                <SelectOption isDisabled value="">
                                  {t('No OVN bridge-mappings found in NNCPs')}
                                </SelectOption>
                              )}
                            </SelectList>
                          </Select>
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>
                                {t('Discovered from ovn.bridge-mappings in NodeNetworkConfigurationPolicies.')}
                              </HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </FormGroup>
                      </>
                    )}

                    {/* VLAN ID (required for localnet, optional for a Linux bridge) */}
                    <FormGroup
                      label={networkType === 'linux-bridge' ? t('VLAN ID (optional)') : t('VLAN ID')}
                      fieldId="netvlan-vlanid"
                      isRequired={networkType === 'ovn-localnet'}
                    >
                      {/* A text field, not NumberInput: NumberInput turns an empty field into 0 on blur. */}
                      <TextInput
                        id="netvlan-vlanid"
                        value={vlanText}
                        inputMode="numeric"
                        onChange={(_e, value) => setVlanText(value)}
                        validated={vlanId !== undefined && !isValidVlanId(vlanId) ? 'error' : 'default'}
                        style={{ maxWidth: '10ch' }}
                      />
                      <FormHelperText>
                        <HelperText>
                          {vlanId !== undefined && !isValidVlanId(vlanId) ? (
                            <HelperTextItem variant="error">{t('VLAN ID must be a whole number from 1 to 4094.')}</HelperTextItem>
                          ) : networkType === 'linux-bridge' ? (
                            <>
                              {untrunked.doubleTagged.length > 0 && (
                                <HelperTextItem variant="warning">
                                  {t('On {{nodes}}, the uplink of {{bridge}} is a VLAN interface, which adds its own VLAN tag: frames on VLAN {{vlan}} would leave the node double-tagged. Leave the VLAN ID empty for this bridge: pods and VMs then use the VLAN of its uplink.', {
                                    nodes: untrunked.doubleTagged.join(', '),
                                    bridge: selectedBridge,
                                    vlan: String(vlanId),
                                  })}
                                </HelperTextItem>
                              )}
                              {untrunkedPlain.length > 0 && (
                                <HelperTextItem variant="warning">
                                  {t('On {{nodes}}, the uplink of {{bridge}} has no NMState trunk tag for VLAN {{vlan}}. Without VLAN filtering on the bridge, pods and VMs on this network land untagged on its native network, not on VLAN {{vlan}}. Allow the VLAN in the uplink\'s trunk tags, or leave the VLAN ID empty if the bridge is already on one VLAN.', {
                                    nodes: untrunkedPlain.join(', '),
                                    bridge: selectedBridge,
                                    vlan: String(vlanId),
                                  })}
                                </HelperTextItem>
                              )}
                              {untrunked.filtering.length > 0 && (
                                <HelperTextItem variant="warning">
                                  {t('On {{nodes}}, {{bridge}} filters VLANs, but its uplink does not allow VLAN {{vlan}} (no trunk tag, and not its access VLAN), so pods and VMs on this network cannot reach VLAN {{vlan}} outside the node. Allow the VLAN in the uplink\'s trunk tags.', {
                                    nodes: untrunked.filtering.join(', '),
                                    bridge: selectedBridge,
                                    vlan: String(vlanId),
                                  })}
                                </HelperTextItem>
                              )}
                              <HelperTextItem>
                                {t('Puts pods and VMs on this VLAN (1–4094). Set it when the bridge carries several VLANs: the bridge needs VLAN filtering, with this VLAN allowed on its uplink port (NMState trunk tags). Leave empty when the bridge is already on one VLAN (for example, its uplink is a VLAN interface): traffic then stays untagged on the bridge.')}
                              </HelperTextItem>
                            </>
                          ) : (
                            <HelperTextItem>{t('VLAN ID (1–4094).')}</HelperTextItem>
                          )}
                        </HelperText>
                      </FormHelperText>
                    </FormGroup>

                    {networkType === 'ovn-localnet' && (
                      <>
                        <FormGroup label={t('Subnet CIDR (optional)')} fieldId="netvlan-subnet-cidr">
                          <TextInput
                            id="netvlan-subnet-cidr"
                            value={subnetCidr}
                            onChange={(_e, value) => setSubnetCidr(value)}
                            placeholder="10.0.0.0/24"
                          />
                        </FormGroup>

                        <FormGroup label={t('Subnet Gateway (optional)')} fieldId="netvlan-subnet-gw">
                          <TextInput
                            id="netvlan-subnet-gw"
                            value={subnetGateway}
                            onChange={(_e, value) => setSubnetGateway(value)}
                            placeholder="10.0.0.1"
                          />
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>
                                {t('The gateway is on the physical network. Its address is reserved so OVN never assigns it to a VM or pod.')}
                              </HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </FormGroup>
                      </>
                    )}

                    {/* MTU (both network types) */}
                    {mtuBridge && (
                      <FormGroup label={t('MTU')} fieldId="netvlan-mtu">
                        <NumberInput
                          id="netvlan-mtu"
                          value={mtu}
                          min={MTU_MIN}
                          max={MTU_MAX}
                          onChange={(e) => {
                            const val = parseInt((e.target as HTMLInputElement).value, 10);
                            setMtuOverride(isNaN(val) ? undefined : val);
                          }}
                          onMinus={() => setMtuOverride(Math.max(MTU_MIN, mtu - 100))}
                          onPlus={() => setMtuOverride(Math.min(MTU_MAX, mtu + 100))}
                          widthChars={6}
                        />
                        <FormHelperText>
                          <HelperText>
                            {mtuIssue ? (
                              <HelperTextItem variant="error">{t(mtuIssue.key, mtuIssue.values)}</HelperTextItem>
                            ) : jumboSupport(uplinkMtu.limit) === 'unknown' ? (
                              <HelperTextItem>
                                {t('The uplink MTU of {{bridge}} is unknown, so 1500 is suggested.', { bridge: mtuBridge })}
                              </HelperTextItem>
                            ) : jumboSupport(uplinkMtu.limit) === 'full' ? (
                              <HelperTextItem>
                                {t('The uplink of {{bridge}} runs at MTU {{limit}} on every node, so jumbo frames (9000) are suggested.', {
                                  bridge: mtuBridge,
                                  limit: String(uplinkMtu.limit),
                                })}
                              </HelperTextItem>
                            ) : jumboSupport(uplinkMtu.limit) === 'partial' ? (
                              <HelperTextItem>
                                {t('Jumbo frames up to MTU {{limit}}: the uplink of {{bridge}} runs below 9000 on {{nodes}}, so {{limit}} is suggested.', {
                                  bridge: mtuBridge,
                                  limit: String(uplinkMtu.limit),
                                  nodes: uplinkMtu.lowNodes.join(', '),
                                })}
                              </HelperTextItem>
                            ) : (
                              <HelperTextItem variant="warning">
                                {t('Jumbo frames are not available: the uplink of {{bridge}} runs at MTU {{limit}} on {{nodes}}.', {
                                  bridge: mtuBridge,
                                  limit: String(uplinkMtu.limit),
                                  nodes: uplinkMtu.lowNodes.join(', '),
                                })}
                              </HelperTextItem>
                            )}
                            <HelperTextItem>
                              {t('Pods and VMs on this network use this MTU. Every device on the VLAN (switches, routers, other hosts) must support it too.')}
                            </HelperTextItem>
                          </HelperText>
                        </FormHelperText>
                      </FormGroup>
                    )}


                    {/* Common fields */}
                    <FormGroup label={t('Target Namespace')} fieldId="netvlan-namespace" isRequired>
                      {nsError ? (
                        <TextInput
                          id="netvlan-namespace"
                          value={targetNamespace}
                          onChange={(_e, value) => setTargetNamespace(value.trim())}
                          placeholder={t('Namespace name')}
                          validated={namespaceIssue ? 'error' : 'default'}
                        />
                      ) : (
                        <Select
                          id="netvlan-namespace"
                          isOpen={nsSelectOpen}
                          onOpenChange={setNsSelectOpen}
                          onSelect={(_e, value) => {
                            setTargetNamespace(value as string);
                            setNsSelectOpen(false);
                          }}
                          selected={targetNamespace}
                          toggle={(toggleRef) => (
                            <MenuToggle
                              ref={toggleRef}
                              onClick={() => setNsSelectOpen(!nsSelectOpen)}
                              isExpanded={nsSelectOpen}
                              style={{ width: '100%' }}
                            >
                              {targetNamespace || t('Select a namespace')}
                            </MenuToggle>
                          )}
                        >
                          <SelectList>
                            {namespaces.map((ns) => (
                              <SelectOption key={ns} value={ns}>
                                {ns}
                              </SelectOption>
                            ))}
                          </SelectList>
                        </Select>
                      )}
                      {namespaceIssue && (
                        <FormHelperText>
                          <HelperText>
                            <HelperTextItem variant="error">{t(namespaceIssue.key)}</HelperTextItem>
                          </HelperText>
                        </FormHelperText>
                      )}
                    </FormGroup>

                    <FormGroup label={t('Network Name')} fieldId="netvlan-name" isRequired>
                      <TextInput
                        id="netvlan-name"
                        value={networkName}
                        onChange={(_e, value) => {
                          nameTouched.current = value !== '';
                          setNetworkName(value);
                        }}
                        validated={nameIssue ? 'error' : 'default'}
                      />
                      <FormHelperText>
                        <HelperText>
                          {nameIssue ? (
                            <HelperTextItem variant="error">{t(nameIssue.key)}</HelperTextItem>
                          ) : (
                            <HelperTextItem>
                              {t('Auto-suggested from bridge/localnet and VLAN ID. Editable.')}
                            </HelperTextItem>
                          )}
                        </HelperText>
                      </FormHelperText>
                    </FormGroup>
                  </Form>
                </CardBody>
              </Card>
            </StackItem>
          )}

          {/* Section C: Review + Create */}
          {!discoveryError && (
            <StackItem>
              <Card>
                <CardTitle>
                  <Title headingLevel="h2">{t('Review & Create')}</Title>
                </CardTitle>
                <CardBody>
                  <Stack hasGutter>
                    <StackItem>
                      <DescriptionList isHorizontal columnModifier={{ default: '2Col' }}>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Network Type')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {networkType === 'linux-bridge'
                              ? t('Linux Bridge VLAN')
                              : t('OVN Localnet VLAN')}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>
                            {networkType === 'linux-bridge' ? t('Bridge') : t('Localnet')}
                          </DescriptionListTerm>
                          <DescriptionListDescription>
                            {(networkType === 'linux-bridge'
                              ? selectedBridge
                              : selectedLocalnet) || '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('VLAN ID')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {vlanText.trim()
                              ? vlanText.trim()
                              : networkType === 'linux-bridge' ? t('None (untagged)') : '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Target Namespace')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {targetNamespace || '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Network Name')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {networkName || '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        {networkType === 'linux-bridge' && (
                          <DescriptionListGroup>
                            <DescriptionListTerm>{t('MAC Spoof Check')}</DescriptionListTerm>
                            <DescriptionListDescription>
                              {macspoofchk ? t('Enabled') : t('Disabled')}
                            </DescriptionListDescription>
                          </DescriptionListGroup>
                        )}
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('MTU')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {String(mtu)}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        {networkType === 'ovn-localnet' && (
                          <DescriptionListGroup>
                            <DescriptionListTerm>{t('Role')}</DescriptionListTerm>
                            <DescriptionListDescription>
                              {role}
                            </DescriptionListDescription>
                          </DescriptionListGroup>
                        )}
                      </DescriptionList>
                    </StackItem>

                    {previewContent && (
                      <StackItem>
                        <Title headingLevel="h3">{t('YAML Preview')}</Title>
                        <div className="netvlan-review-yaml">
                          <CodeBlock>
                            <CodeBlockCode>{previewContent}</CodeBlockCode>
                          </CodeBlock>
                        </div>
                      </StackItem>
                    )}

                    {createError && (
                      <StackItem>
                        <Alert variant="danger" title={t('Failed to create VLAN network')} isInline>
                          {createError}
                        </Alert>
                      </StackItem>
                    )}

                    {createSuccess && (
                      <StackItem>
                        <Alert variant="success" title={t('VLAN network created')} isInline>
                          {createSuccess}
                        </Alert>
                      </StackItem>
                    )}

                    <StackItem>
                      <div className="netvlan-actions">
                        <ActionGroup>
                          <Button
                            variant="primary"
                            onClick={handleCreate}
                            isDisabled={creating || !canCreate || Boolean(createSuccess)}
                            isLoading={creating}
                          >
                            {creating ? t('Creating...') : t('Create')}
                          </Button>
                          {createSuccess && (
                            <Button variant="secondary" onClick={handleCreateAnother}>
                              {t('Create another')}
                            </Button>
                          )}
                          <Button variant="link" onClick={goNetworkHub}>
                            {t('Back to Network')}
                          </Button>
                        </ActionGroup>
                      </div>
                    </StackItem>
                  </Stack>
                </CardBody>
              </Card>
            </StackItem>
          )}
        </Stack>
      </PageSection>

      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        variant="small"
        aria-labelledby="netvlan-delete-title"
      >
        <ModalHeader title={t('Delete VLAN network')} labelId="netvlan-delete-title" titleIconVariant="warning" />
        <ModalBody>
          {deleteTarget && (
            <Stack hasGutter>
              <StackItem>
                {deleteTarget.type === 'nad'
                  ? t('Delete NetworkAttachmentDefinition {{name}} in {{namespace}}? Pods and VMs can no longer attach to this network. This cannot be undone.', {
                      name: deleteTarget.name,
                      namespace: deleteTarget.namespace,
                    })
                  : t('Delete ClusterUserDefinedNetwork {{name}} ({{namespace}})? OVN-Kubernetes removes its NetworkAttachmentDefinitions, and pods and VMs can no longer attach to this network. This cannot be undone.', {
                      name: deleteTarget.name,
                      namespace: deleteTarget.namespace,
                    })}
              </StackItem>
              {deleteError && (
                <StackItem>
                  <Alert variant="danger" title={t('Failed to delete')} isInline>
                    {deleteError}
                  </Alert>
                </StackItem>
              )}
            </Stack>
          )}
        </ModalBody>
        <ModalFooter>
          <Button
            variant="danger"
            onClick={() => deleteTarget && handleDelete(deleteTarget)}
            isDisabled={Boolean(deleting)}
            isLoading={Boolean(deleting)}
          >
            {t('Delete')}
          </Button>
          <Button variant="link" onClick={() => setDeleteTarget(null)} isDisabled={Boolean(deleting)}>
            {t('Cancel')}
          </Button>
        </ModalFooter>
      </Modal>
    </>
  );
};

export default NetworkVlanPage;
