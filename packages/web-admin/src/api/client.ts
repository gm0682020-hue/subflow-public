let memoryCsrfToken: string | null = null;

export function setMemoryCsrfToken(token: string | null): void {
  memoryCsrfToken = token;
}

export function isEnglishLocale(locale?: string): boolean {
  return Boolean(locale && locale.toLowerCase().startsWith('en'));
}

export function applyDocumentLocale(locale?: string): void {
  const isEn = isEnglishLocale(locale);
  document.documentElement.dir = isEn ? 'ltr' : 'rtl';
  document.documentElement.lang = isEn ? 'en' : 'fa';
}

export interface ChannelState {
  enabled: boolean;
  chatId: string;
  verified: boolean;
  verifiedAt: number | null;
  chatTitle: string | null;
  lastError: string | null;
}

export interface AdminUiCopy {
  locale: string;
  panelTitle: string;
  logout: string;
  toman: string;
  statusFeedback: Record<'saving' | 'loading' | 'processing' | 'savedOk' | 'actionOk', string>;
  tabs: Record<
    | 'overview'
    | 'reports'
    | 'orders'
    | 'receipts'
    | 'transactions'
    | 'catalog'
    | 'users'
    | 'subscriptions'
    | 'panels'
    | 'marketing'
    | 'settings'
    | 'security'
    | 'audit'
    | 'docs',
    string
  >;
  navGroups: Record<
    | 'overview'
    | 'finance'
    | 'customers'
    | 'store'
    | 'infra'
    | 'catalogUsers'
    | 'infraGrowth'
    | 'system'
    | 'menuToggle',
    string
  >;
  common: Record<
    | 'closeModal'
    | 'selectAll'
    | 'selectedCount'
    | 'clearSelection'
    | 'apply'
    | 'confirm'
    | 'cancel'
    | 'edit'
    | 'details'
    | 'search'
    | 'filter'
    | 'all'
    | 'before'
    | 'after'
    | 'preview'
    | 'save'
    | 'active'
    | 'inactive'
    | 'enable'
    | 'disable'
    | 'refresh'
    | 'noData'
    | 'loadMoreBtn'
    | 'openDrawer'
    | 'copy'
    | 'copied'
    | 'exportCsv'
    | 'quickFindPlaceholder'
    | 'unitGb'
    | 'unitOf'
    | 'unitDay'
    | 'unitHour'
    | 'compactThousand'
    | 'compactMillion'
    | 'noChartData',
    string
  >;
  metrics: Record<
    | 'totalUsers'
    | 'activeSubscriptions'
    | 'totalRevenue'
    | 'pendingReceipts'
    | 'avgPurchase'
    | 'payingUsers'
    | 'upstreamHealth'
    | 'healthy'
    | 'unhealthy'
    | 'failedOrders'
    | 'failedArchivesBanner'
    | 'retryFailedArchives'
    | 'retry'
    | 'refund'
    | 'providerStats'
    | 'circuitLabel'
    | 'latencyLabel'
    | 'optionsLabel'
    | 'excludeAdminsLabel'
    | 'revenueBreakdownTitle'
    | 'customerRevenue'
    | 'adminRevenue'
    | 'grossRevenue'
    | 'walletOrdersRevenue'
    | 'directReceiptsRevenue'
    | 'walletTopupsApproved'
    | 'last24hRevenue'
    | 'last30dRevenue'
    | 'excludedAdminsCount'
    | 'pnlTitle'
    | 'pnlWindowToday'
    | 'pnlWindow7d'
    | 'pnlWindow30d'
    | 'pnlWindowAll'
    | 'pnlGross'
    | 'pnlCost'
    | 'pnlDiscounts'
    | 'pnlCommissions'
    | 'pnlNetMargin'
    | 'backupTitle'
    | 'backupBtn'
    | 'backupArchiveBtn'
    | 'backupDownloadBtn'
    | 'backupRestoreTitle'
    | 'backupRestoreDesc'
    | 'backupRestoreLatestBtn'
    | 'backupRestoreLatestLabel'
    | 'backupRestoreUploadLabel'
    | 'backupRestoreUploadBtn'
    | 'backupRestoreRowBtn'
    | 'backupRestoreNotSupported'
    | 'backupRestoreConfirmLatest'
    | 'backupRestoreConfirmFile'
    | 'backupRestoreConfirmUpload'
    | 'backupRestoreDonePrefix'
    | 'backupRestoreColAction'
    | 'cfBridgeTitle'
    | 'cfBridgeDesc'
    | 'cfBridgeRowsLabel'
    | 'cfBridgeReceiptsLabel'
    | 'cfBridgeExportBtn'
    | 'cfBridgeIncludeReceipts'
    | 'cfBridgeImportLabel'
    | 'cfBridgeImportBtn'
    | 'cfBridgeDirectTitle'
    | 'cfBridgePushBtn'
    | 'cfBridgePullBtn'
    | 'cfBridgeCliHint'
    | 'cfBridgeMissingFields'
    | 'cfBridgeConfirmImport'
    | 'cfBridgeConfirmPush'
    | 'cfBridgeConfirmPull'
    | 'cfBridgeImportDone'
    | 'cfBridgePushDone'
    | 'cfBridgePullDone'
    | 'assuranceRunBtn'
    | 'chartsRevenueTitle'
    | 'chartsUsersTitle'
    | 'userAnalyticsTitle'
    | 'panelAnalyticsTitle'
    | 'databaseAnalyticsTitle'
    | 'backupInspectorTitle'
    | 'topSpendersTitle'
    | 'topReferrersTitle'
    | 'topProductsTitle'
    | 'paymentSplitTitle'
    | 'newUsers7d'
    | 'newUsers30d'
    | 'conversionRate'
    | 'repeatBuyers'
    | 'trialOnlyUsers'
    | 'walletLiability'
    | 'adminWalletLiability'
    | 'zeroCostWarningTitle'
    | 'zeroCostWarningBody'
    | 'botBlockedLabel'
    | 'profitMarginPct'
    | 'dbSizeLabel'
    | 'walSizeLabel'
    | 'dbPagesLabel'
    | 'dbTablesCountLabel'
    | 'dbTotalRowsLabel'
    | 'colTableName'
    | 'colRowCount'
    | 'colIndexes'
    | 'backupFilesCountLabel'
    | 'backupTotalSizeLabel'
    | 'backupDirLabel'
    | 'colFileName'
    | 'colCategory'
    | 'viewFailedOrdersBtn'
    | 'emptyReferrers'
    | 'emptyBackups'
    | 'permissionWarningLabel'
    | 'overviewIntroTitle'
    | 'overviewIntroText'
    | 'backupHowBuiltTitle'
    | 'backupHowScheduled'
    | 'backupHowPreDeploy'
    | 'backupHowManual'
    | 'analyticsRangeNote'
    | 'goToDbBackupsBtn'
    | 'setupBannerTitle'
    | 'setupBannerSubtitle'
    | 'setupBannerBtn'
    | 'provisionalPending'
    | 'expiringSoon24h'
    | 'highUsage85'
    | 'rejectedReceipts7d'
    | 'manualPendingAlerts'
    | 'fraudClawbackLabel'
    | 'actionQueueTitle'
    | 'actionQueueEmpty'
    | 'viewAllBtn',
    string
  >;
  orders: {
    introTitle: string;
    introText: string;
    filterAll: string;
    filterCompleted: string;
    filterFailed: string;
    filterInProgress: string;
    filterAwaitingReceipt: string;
    filterRejectedRefunded: string;
    searchPlaceholder: string;
    typeAll: string;
    typePurchase: string;
    typeRenew: string;
    typeTrial: string;
    methodAll: string;
    methodWallet: string;
    methodCard: string;
    methodFree: string;
    colId: string;
    colUser: string;
    colTypeMethod: string;
    colProductPanel: string;
    colAmount: string;
    colStatus: string;
    colTime: string;
    detailModalTitle: string;
    paidViaWalletNotice: string;
    paidViaCardNotice: string;
    paidViaFreeNotice: string;
    receiptImageTitle: string;
    walletTraceTitle: string;
    errorTraceTitle: string;
    resendLinkBtn: string;
    dismissOrderBtn: string;
    resendOk: string;
    emptyList: string;
    orderTypes: Record<string, string>;
    paymentMethods: Record<string, string>;
    statuses: Record<string, string>;
  };
  transactions: {
    introTitle: string;
    introText: string;
    searchPlaceholder: string;
    typeAll: string;
    minAmountLabel: string;
    maxAmountLabel: string;
    dateFromLabel: string;
    dateToLabel: string;
    userIdLabel: string;
    sortByLabel: string;
    sortNewest: string;
    sortAmountDesc: string;
    sortAmountAsc: string;
    analyticsBreakdownTitle: string;
    totalCredits: string;
    totalDebits: string;
    totalTopups: string;
    totalCommissions: string;
    totalRefunds: string;
    netFlow: string;
    colId: string;
    colUser: string;
    colType: string;
    colAmount: string;
    colBalanceAfter: string;
    colRef: string;
    colNote: string;
    colTime: string;
    detailModalTitle: string;
    emptyList: string;
    categoryAll: string;
    categoryDeposits: string;
    categoryInApp: string;
    deleteBtn: string;
    deleteConfirmTitle: string;
    deleteAdjustBalanceCheck: string;
    deletedOk: string;
    quickAdjustTitle: string;
    totalClawbacks: string;
    types: Record<string, string>;
  };
  panels: {
    introTitle: string;
    introText: string;
    addPanelTitle: string;
    editPanelTitle: string;
    instanceKeyLabel: string;
    instanceKeyTip: string;
    adapterTypeLabel: string;
    adapterTypeTip: string;
    adapterTypes: Record<string, string>;
    displayNameLabel: string;
    baseUrlLabel: string;
    baseUrlTip: string;
    apiKeyLabel: string;
    apiKeyTip: string;
    usernameLabel: string;
    passwordLabel: string;
    subBaseUrlLabel: string;
    subBaseUrlTip: string;
    defaultInboundLabel: string;
    defaultInboundTip: string;
    defaultFlowLabel: string;
    defaultFlowTip: string;
    sortOrderLabel: string;
    sortOrderTip: string;
    credSavedHintPrefix: string;
    credLeaveBlankHint: string;
    baseUrlNoteSanaei: string;
    authMethodHintSanaei: string;
    notesLabel: string;
    createBtn: string;
    testBtn: string;
    probeBtn: string;
    probeDiscoveredSubHint: string;
    probeNoInboundsHint: string;
    restartCoreBtn: string;
    restartCoreConfirm: string;
    restartCoreOk: string;
    backupTgBtn: string;
    backupTgOk: string;
    telemetryTitle: string;
    cpuLabel: string;
    ramLabel: string;
    diskLabel: string;
    onlineLabel: string;
    clientsSummaryLabel: string;
    inboundsCountLabel: string;
    engineLabel: string;
    successRateLabel: string;
    deleteConfirm: string;
    panelGroupLabel: string;
    panelGroupPlaceholder: string;
    subTemplateLabel: string;
    subTemplateTip: string;
    cloneApiBtn: string;
    cloneBannerHint: string;
    quickCreateServiceBtn: string;
    endpointsOverrideTitle: string;
    endpointsOverrideTip: string;
    extraHeadersLabel: string;
    customEndpointsLabel: string;
    customHttpBuilderTitle: string;
    authModeLabel: string;
    authModes: Record<'bearer' | 'header' | 'query' | 'basic' | 'cookie_login' | 'token_login' | 'none', string>;
    authHeaderNameLabel: string;
    authQueryParamLabel: string;
    loginPathLabel: string;
    loginUsernameFieldLabel: string;
    loginPasswordFieldLabel: string;
    loginTokenPathLabel: string;
    customHttpEndpointsTitle: string;
    customHttpOps: Record<'health' | 'create' | 'get' | 'renew' | 'enable' | 'disable' | 'resetUsage' | 'updateLimits' | 'revokeLink' | 'listOptions', string>;
    extractorsTitle: string;
    extractorLabels: Record<'dataPath' | 'idPath' | 'usernamePath' | 'subscriptionUrlPath' | 'statusPath' | 'usedBytesPath' | 'totalBytesPath' | 'expiresAtPath', string>;
    endpointTesterTitle: string;
    endpointTesterBtn: string;
    endpointTesterMethodLabel: string;
    endpointTesterPathLabel: string;
    endpointTesterBodyLabel: string;
    endpointTesterRunBtn: string;
    endpointTesterResponseLabel: string;
    emptyPanelsTitle: string;
    emptyPanelsDesc: string;
    sanaeiAuthModeLabel: string;
    sanaeiAuthTokenMode: string;
    sanaeiAuthSessionMode: string;
    optionalSectionTitle: string;
    sanaeiOptionalTitle: string;
    adapterSummaries: Record<string, string>;
    stepConnTitle?: string;
    stepAdapterTitle?: string;
    stepAdvancedTitle?: string;
    pricingStepTitle?: string;
    pricingBtn?: string;
    pricingModalTitle?: string;
    defaultPricePerGbLabel?: string;
    defaultPricePerGbTip?: string;
    defaultCostPerGbLabel?: string;
    defaultCostPerGbTip?: string;
    pricingPreviewLabel?: string;
    applyPricingCheckPrice?: string;
    applyPricingCheckCost?: string;
    applyPricingNowBtn?: string;
    sellPerGbBadgePrefix?: string;
    costPerGbBadgePrefix?: string;
  };
  receipts: {
    pending: string;
    approved: string;
    rejected: string;
    all: string;
    introTitle: string;
    introText: string;
    emptyList: string;
    statuses: Record<'pending' | 'approved' | 'rejected', string>;
    searchPlaceholder: string;
    approve: string;
    reject: string;
    reasonPlaceholder: string;
    purposeTopup: string;
    purposeOrder: string;
    noImage: string;
    archiveStatusLabel: string;
    archiveRetryOne: string;
    cardLabel: string;
    adjustedAmountLabel: string;
    reasonNoteLabel: string;
    editApprovedAmountLabel: string;
    underpayBtn: string;
    underpayPreviewHint: string;
    presetReasonsTitle: string;
    presetRejectionReasons: string[];
    zoomBtn: string;
    closeZoom: string;
    zoomInBtn: string;
    zoomOutBtn: string;
    rotateBtn: string;
    resetViewBtn: string;
    openUserProfile: string;
    desiredUsernameLabel: string;
    underpaidSavedMsg: string;
    approvedMsg: string;
    rejectedMsg: string;
    filterInstantPending: string;
    filterManualPending: string;
    instantBadge: string;
    duplicateWarning: string;
    duplicateMatchesLabel: string;
    impactTitle: string;
    impactProvisionalOrder: string;
    impactProvisionalSub: string;
    impactWalletCredit: string;
    impactDownstreamOrders: string;
    rejectAutoRevokeBtn: string;
    rejectSoftManualBtn: string;
    restrictUserInstantCheck: string;
    enforceAutoBtn: string;
    enforceResolvedBtn: string;
    batchApproveBtn: string;
    batchApproveConfirm: string;
    batchApprovedMsg: string;
    enforcementStatuses: Record<'none' | 'auto_revoked' | 'manual_pending' | 'manual_resolved', string>;
    archiveStatuses: Record<'not_queued' | 'disabled' | 'pending' | 'archived' | 'failed', string>;
  };
  monitoring: Record<
    | 'sectionTitle'
    | 'runNowBtn'
    | 'allHealthyMsg'
    | 'hasErrorsMsg'
    | 'healthyBadge'
    | 'errorBadge'
    | 'colSubsystem'
    | 'colSeverity'
    | 'colMessage'
    | 'colStatus'
    | 'resolvedStatus'
    | 'openStatus',
    string
  >;
  providers: Record<
    | 'killSwitchActive'
    | 'killSwitchToggle'
    | 'killSwitchSaved'
    | 'resellerLabel'
    | 'usersCountLabel'
    | 'usageLabel'
    | 'timeoutLabel'
    | 'timeoutTip'
    | 'maxRetriesLabel'
    | 'maxRetriesTip'
    | 'applyControlsBtn'
    | 'controlsSaved'
    | 'recentErrorsLabel',
    string
  >;
  cards: Record<
    | 'title'
    | 'rotationModeLabel'
    | 'modeSingleManual'
    | 'modeRoundRobin'
    | 'modeRandom'
    | 'modeLeastDailyVolume'
    | 'activeCardLabel'
    | 'firstActiveFallback'
    | 'colLabel'
    | 'colCardNumber'
    | 'colCardHolder'
    | 'colUsageCap'
    | 'colStatus'
    | 'colActions'
    | 'unlimited'
    | 'active'
    | 'inactive'
    | 'activate'
    | 'deactivate'
    | 'labelInput'
    | 'dailyCapInput'
    | 'isActiveCheckbox'
    | 'addBtn'
    | 'updateBtn'
    | 'savedMsg',
    string
  >;
  catalog: Record<
    | 'addProduct'
    | 'editProduct'
    | 'addVariant'
    | 'name'
    | 'description'
    | 'provider'
    | 'pricingMode'
    | 'pricingFixed'
    | 'pricingCustom'
    | 'pricingBoth'
    | 'minDays'
    | 'maxDays'
    | 'daysStep'
    | 'minGb'
    | 'maxGb'
    | 'gbStep'
    | 'basePrice'
    | 'dayPrice'
    | 'gbPrice'
    | 'providerConfig'
    | 'trafficGb'
    | 'durationDays'
    | 'priceToman'
    | 'serviceIds'
    | 'active'
    | 'save'
    | 'edit'
    | 'cancel'
    | 'delete'
    | 'gbUnit'
    | 'dayUnit'
    | 'calculatorTitle'
    | 'calculateBtn'
    | 'calculatedResult'
    | 'errorPrefix'
    | 'allowCustomUsername'
    | 'initialStatusLabel'
    | 'dataLimitResetLabel'
    | 'hwidLimitLabel'
    | 'graceDaysLabel'
    | 'graceGbLabel'
    | 'extraJsonLabel'
    | 'servicesPickerTitle'
    | 'groupsPickerTitle'
    | 'inboundsPickerTitle'
    | 'flowLabel'
    | 'limitIpLabel'
    | 'limitHwidLabel'
    | 'groupLabel'
    | 'autoResetDaysLabel'
    | 'costPriceLabel'
    | 'quickMultiplierTitle'
    | 'quickMultiplierScopeLabel'
    | 'scopeAll'
    | 'scopeProvider'
    | 'scopeProduct'
    | 'multiplierLabel'
    | 'roundStepLabel'
    | 'applyToVariantsCheck'
    | 'applyToCustomCheck'
    | 'previewPricesBtn'
    | 'applyBulkPricesBtn'
    | 'noOptionsHint'
    | 'applyNoDailyFormulaBtn'
    | 'deleteConfirm'
    | 'deleteVariantConfirm'
    | 'newProductToggleBtn'
    | 'editingProductBanner'
    | 'saveChangesBtn'
    | 'prePurchaseMessageLabel'
    | 'prePurchaseMessageTip'
    | 'deliveryMessageLabel'
    | 'deliveryMessageTip'
    | 'allowInstantDeliveryLabel'
    | 'duplicateVariantBtn'
    | 'zeroCostWarningBadge'
    | 'profitCol'
    | 'selectAllOptionsBtn'
    | 'clearOptionsBtn'
    | 'reloadOptionsBtn'
    | 'sampleQuoteLabel'
    | 'calcFromProductBtn'
    | 'quickPresetsTitle'
    | 'quickPresetsBtn'
    | 'marginPresetBtnPrefix'
    | 'customSectionTitle'
    | 'panelPricingBannerTitle'
    | 'usePanelPricingLabel'
    | 'panelRateHintPrefix'
    | 'serviceCostSectionTitle'
    | 'costModeLabel'
    | 'costModeInherit'
    | 'costModePerGb'
    | 'costModeFixed'
    | 'costPricePerGbLabel'
    | 'costFixedLabel'
    | 'inheritVariantPriceLabel'
    | 'inheritVariantCostLabel'
    | 'inheritedBadge'
    | 'perGbUnit'
    | 'applyPanelPricingBtn'
    | 'effectiveCostBadgePrefix'
    | 'effectiveSellBadgePrefix'
    | 'sampleCostLabel',
    string
  >;
  users: {
    searchPlaceholder: string;
    search: string;
    filterAll: string;
    filterBanned: string;
    filterHasSubs: string;
    details: string;
    ban: string;
    unban: string;
    adjustWallet: string;
    reason: string;
    walletQuickReasons: string[];
    apply: string;
    resetTrial: string;
    balance: string;
    trialUsed: string;
    trialAvailable: string;
    statsSuccess: string;
    statsTotal: string;
    statsAvg: string;
    subscriptionsCount: string;
    noSubs: string;
    ordersLabel: string;
    receiptsLabel: string;
    imageLink: string;
    transactionsLabel: string;
    subsBrowserTitle: string;
    syncSub: string;
    enableSub: string;
    disableSub: string;
    resetUsageSub: string;
    copyLinkSub: string;
    retryOrder: string;
    retryWithUsernamePlaceholder: string;
    refundOrder: string;
    promoteTgAdmin: string;
    demoteTgAdmin: string;
    tgAdminBadge: string;
    introTitle: string;
    introText: string;
    filterTgAdmins: string;
    giftTitle: string;
    giftProductLabel: string;
    giftProductTip: string;
    giftGbLabel: string;
    giftGbTip: string;
    giftDaysLabel: string;
    giftDaysTip: string;
    giftUsernameLabel: string;
    giftUsernameTip: string;
    giftNotifyLabel: string;
    giftSubmitBtn: string;
    giftSuccess: string;
    dmTitle: string;
    dmLabel: string;
    dmTip: string;
    dmPlaceholder: string;
    dmSendBtn: string;
    dmSuccess: string;
    viewConfigsBtn: string;
    filterBotBlocked: string;
    filterPendingTicket: string;
    exportUsersCsvBtn: string;
    exportLedgerCsvBtn: string;
    notesLabel: string;
    notesTip: string;
    saveNotesBtn: string;
    customCommissionLabel: string;
    customCommissionTip: string;
    saveCommissionBtn: string;
    filterActiveSubs: string;
    filterZeroOrders: string;
    filterTrialNoPurchase: string;
    filterInstantBlocked: string;
    filterHasRejectedReceipt: string;
    colTrust: string;
    instantAllowedBadge: string;
    instantBlockedBadge: string;
    toggleInstantBlockBtn: string;
    toggleInstantUnblockBtn: string;
    trustNotePlaceholder: string;
    drawerTitle: string;
    drawerTabs: Record<'receipts' | 'subs' | 'wallet' | 'orders' | 'tools', string>;
    minBalanceLabel: string;
    minSpentLabel: string;
    sortByLabel: string;
    sortCreated: string;
    sortWallet: string;
    sortSpent: string;
    sortOrders: string;
    colIdUser: string;
    colWallet: string;
    colOrdersSpent: string;
    colSubsTrial: string;
    colStatus: string;
    bulkActionLabel: string;
    bulkCreditBtn: string;
    bulkBanBtn: string;
    bulkUnbanBtn: string;
    bulkDmBtn: string;
    detailModalTitle: string;
    emptyList: string;
    referralCodeLabel: string;
    invitedCountLabel: string;
    sentMessagesLabel: string;
    loadMoreMessagesBtn: string;
    noMessages: string;
    messageSentBadge: string;
    messageFailedBadge: string;
    messageKinds: Record<string, string>;
  };
  settings: {
    introTitle: string;
    introText: string;
    subtabs: Record<'setup' | 'apis' | 'cards' | 'trial' | 'referral' | 'telegram' | 'channels' | 'ops' | 'texts' | 'apps', string>;
    setupSubtabDesc: string;
    apisSubtabDesc: string;
    brandSectionTitle: string;
    brandNameLabel: string;
    brandTitleLabel: string;
    telegramMenuButtonLabel: string;
    telegramMenuButtonTip: string;
    heroSubtitleLabel: string;
    brandAccentColorLabel: string;
    currencyLabelText: string;
    walletTopupPresetsLabel: string;
    walletMinTopupLabel: string;
    usernamePrefixLabel: string;
    usernamePrefixTip: string;
    adminLangLabel: string;
    adminLangFa: string;
    adminLangEn: string;
    langSwitchBtn: string;
    themeDarkBtn: string;
    themeLightBtn: string;
    saveBrandBtn: string;
    checklistTitle: string;
    checklistSteps: Record<'identity' | 'apis' | 'catalog' | 'payments' | 'channels' | 'trial', string>;
    checklistGoBtn: string;
    checklistDoneBadge: string;
    checklistTodoBadge: string;
    checklistAdvisories: Record<'zero_cost_variants' | 'default_brand_name', string>;
    noPanelsHint: string;
    systemUpdateTitle: string;
    systemUpdateDesc: string;
    currentVersionLabel: string;
    latestVersionLabel: string;
    commitLabel: string;
    updaterModeLabel: string;
    updaterModeSystemd: string;
    updaterModeCli: string;
    trackedInstallsLabel: string;
    updateAvailableBadge: string;
    upToDateBadge: string;
    checkUpdatesBtn: string;
    applyUpdateBtn: string;
    viewReleaseBtn: string;
    githubRepoLabel: string;
    manualCommandLabel: string;
    cardsSubtabDesc: string;
    trialSubtabDesc: string;
    telegramSubtabDesc: string;
    channelsSubtabDesc: string;
    opsSubtabDesc: string;
    textsSubtabDesc: string;
    appsSubtabDesc: string;
    advancedLegacyToggle: string;
    rawJsonToggle: string;
    referralSubtabDesc: string;
    referralTextPlaceholderHint: string;
    referralPreviewLabel: string;
    bannerStudio: {
      galleryTitle: string;
      galleryDesc: string;
      uploadCustomBtn: string;
      deleteCustomBtn: string;
      sendAllBtnPrefix: string;
      sendingLabel: string;
      loadErrorFallback: string;
      uploadSuccess: string;
      deleteSuccess: string;
      sendOneSuccess: string;
      sendAllSuccessPrefix: string;
      noAdminError: string;
      sendErrorFallback: string;
      activeBadge: string;
      selectBtn: string;
      sendOneBtn: string;
      editOverrideBtn: string;
      closeOverrideBtn: string;
      overrideCaptionLabel: string;
      overrideButtonLabel: string;
      adminSectionTitle: string;
      adminSectionDesc: string;
      adminButtonLabel: string;
      activeBannerLabel: string;
      adminCaptionLabel: string;
      referralSectionTitle: string;
      referralSectionDesc: string;
      twoMsgToggleLabel: string;
      referralBannerLabel: string;
      sameAsActiveOption: string;
      forwardBtnLabel: string;
      statsTemplateLabel: string;
      statsVarsHint: string;
      forwardCaptionLabel: string;
      forwardVarsHint: string;
      previewTopLabel: string;
      previewBottomLabel: string;
      currencyFallback: string;
      sampleButtonFallback: string;
    };
    tgWebhookTitle: string;
    tgBotUsernameLabel: string;
    tgWebhookUrlLabel: string;
    tgPendingUpdatesLabel: string;
    tgLastErrorLabel: string;
    tgRefreshStatusBtn: string;
    tgSendTestAlertBtn: string;
    tgTestAlertOk: string;
    groupTabs: Record<'setup' | 'payments' | 'rules' | 'texts' | 'system', string>;
    unsavedBanner: string;
    discardBtn: string;
    saveAllBtn: string;
    registerWebhookBtn: string;
    instantTitle: string;
    instantEnabledLabel: string;
    instantPurchaseLabel: string;
    instantRenewLabel: string;
    instantTopupLabel: string;
    instantMaxPendingLabel: string;
    instantMaxAmountLabel: string;
    instantBlockDupLabel: string;
    instantAutoRestrictLabel: string;
    paymentMethodsTitle: string;
    paymentCardEnabledLabel: string;
    paymentWalletEnabledLabel: string;
    forcedJoinTitle: string;
    forcedJoinEnabledLabel: string;
    remindersHoursLabel: string;
    referralPendingNoticeLabel: string;
    textsSearchPlaceholder: string;
    textsResetDefaultBtn: string;
    instantDeliveryNoticeLabel: string;
    receiptSoftRejectedNoticeLabel: string;
    saveSettings: string;
    testConnection: string;
    cardNumber: string;
    cardHolder: string;
    supportHandle: string;
    faqManagerTitle: string;
    faqManagerDesc: string;
    faqQuestionPlaceholder: string;
    faqAnswerPlaceholder: string;
    faqAddBtn: string;
    faqEmptyText: string;
    faqLimitReached: string;
    faqIntroText: string;
    referralEnabled: string;
    referralSectionTitle?: string;
    referralPercent: string;
    referralModeLabel: string;
    referralModeAll: string;
    referralModeFirst: string;
    referralMinReceiptLabel: string;
    referralText: string;
    maintenanceTitle: string;
    maintenanceEnabledLabel: string;
    maintenanceMsgLabel: string;
    maintenanceTip: string;
    remindersTitle: string;
    remindersEnabledLabel: string;
    remindersPercentLabel: string;
    remindersGbLabel: string;
    remindersTip: string;
    trialEnabled: string;
    trialProvider: string;
    trialVolumeGb: string;
    trialDurationHours: string;
    trialServices: string;
    trialMaxTotalPerUser: string;
    trialProviderEnabled: string;
    trialProviderMaxClaims: string;
    trialProviderVolumeGb: string;
    trialProviderDurationHours: string;
    trialProviderLabel: string;
    trialTunnelsSection: string;
    providerDeliveryNoticesTitle: string;
    providerDeliveryNoticesHint: string;
    providerPrePurchaseNoticesTitle: string;
    providerPrePurchaseNoticesHint: string;
    walletConfirmModeLabel: string;
    walletConfirmModeAlways: string;
    walletConfirmModeNotice: string;
    walletConfirmModeOff: string;
    trialPrimaryPlanTitle: string;
    trialSecondaryPlanTitle: string;
    adminChatIds: string;
    tgAdminsTitle: string;
    tgAdminTargetPlaceholder: string;
    tgAdminDisplayNamePlaceholder: string;
    tgAdminRoleLabel: string;
    roleAdmin: string;
    roleSuperAdmin: string;
    addTgAdminBtn: string;
    removeTgAdminBtn: string;
    tgAdminPendingBind: string;
    channelsTitle: string;
    archiveChannelTitle: string;
    alertsChannelTitle: string;
    channelEnabledLabel: string;
    channelIdLabel: string;
    channelIdPlaceholder: string;
    verifyChannelBtn: string;
    channelVerified: string;
    channelUnverified: string;
    channelTitleLabel: string;
    clientAppsTitle: string;
    guidesTitle: string;
    botTextsTitle: string;
    welcomeText: string;
    cardText: string;
    cardReceiptHintText: string;
    supportText: string;
    buyServiceTitleText: string;
    buyServiceIntroText: string;
    checkoutFooterText: string;
    walletConfirmPromptText: string;
    walletConfirmButtonText: string;
    walletCancelButtonText: string;
    orderProcessingText: string;
    deliveryMultiplierNoteText: string;
    replacementWarningText: string;
    shopButtonLabel: string;
    botMenuLabelsTitle: string;
    botButtonEmojisTitle: string;
    botButtonEmojisHint: string;
    botTextsDefaultHint: string;
    guideTitleLabel: string;
    guideStepsLabel: string;
    legacyFallbackSuffix: string;
    trialPolicyLabel: string;
    trialFixedProvider: string;
    trialChooseProduct: string;
    trialGlobalOne: string;
    allowZeroPrice: string;
    deliveryTypeLabel: string;
    deliveryUrlLabel: string;
    deliveryFileIdLabel: string;
    botTextExamples: {
      welcome: string;
      card: string;
      cardReceiptHint: string;
      support: string;
      faqIntro: string;
      buyServiceTitle: string;
      buyServiceIntro: string;
      checkoutFooter: string;
      walletConfirmPrompt: string;
      walletConfirmButton: string;
      walletCancelButton: string;
      orderProcessing: string;
      deliveryMultiplierNote: string;
      replacement: string;
    };
    botMenuItems: Array<{ key: string; label: string; example: string }>;
    botTextsCategories?: Record<'all' | 'general' | 'checkout' | 'walletReceipts' | 'renewTrial' | 'menus', string>;
    extraBotTexts?: Array<{
      key: string;
      label: string;
      example: string;
      category: 'general' | 'checkout' | 'walletReceipts' | 'renewTrial';
      rows?: number;
    }>;
  };
  security: Record<
    | 'totpTitle'
    | 'totpEnabled'
    | 'totpDisabled'
    | 'enableTotp'
    | 'confirmTotp'
    | 'disableTotp'
    | 'totpCodePlaceholder'
    | 'passwordPlaceholder'
    | 'recoveryCodesWarning'
    | 'logoutAll'
    | 'sessionsTitle'
    | 'revokeSessionBtn'
    | 'currentSessionBadge'
    | 'changePasswordTitle'
    | 'currentPasswordLabel'
    | 'newPasswordLabel'
    | 'confirmPasswordLabel'
    | 'changePasswordBtn'
    | 'passwordChangedOk'
    | 'passwordMismatch'
    | 'loginAttemptsTitle'
    | 'colUsername'
    | 'colOutcome'
    | 'attemptSuccess'
    | 'attemptFailed',
    string
  >;
  audit: Record<
    | 'id'
    | 'action'
    | 'target'
    | 'ip'
    | 'payload'
    | 'time'
    | 'filterActionLabel'
    | 'actionFilterPlaceholder'
    | 'searchPlaceholder'
    | 'filterBtn'
    | 'subtabAdminAudit'
    | 'subtabSystemLogs'
    | 'subtabDatabase'
    | 'databaseSummaryTip'
    | 'levelLabel'
    | 'levelAll'
    | 'levelError'
    | 'levelWarn'
    | 'levelInfo'
    | 'eventLabel'
    | 'metaLabel'
    | 'refreshLogs'
    | 'showMore'
    | 'showLess',
    string
  >;
  tooltips: Record<
    | 'archiveChannel'
    | 'alertsChannel'
    | 'customBounds'
    | 'providerConfig'
    | 'totpSecurity'
    | 'adminPasswordCurrent'
    | 'totpCodeInput'
    | 'cardRotationMode'
    | 'activeCardId'
    | 'newCardNumber'
    | 'newCardHolder'
    | 'newCardDailyLimit'
    | 'allowZeroPrice'
    | 'paymentCardLegacy'
    | 'supportHandle'
    | 'faqManager'
    | 'trialEnabled'
    | 'trialPolicyMode'
    | 'trialProvider'
    | 'trialVolumeGb'
    | 'trialDurationHours'
    | 'trialMaxTotalPerUser'
    | 'providerDeliveryNotices'
    | 'providerPrePurchaseNotices'
    | 'trialServices'
    | 'adminChatIds'
    | 'clientAppsField'
    | 'guidesField'
    | 'botTextsField'
    | 'productName'
    | 'productDescription'
    | 'productProvider'
    | 'productPricingMode'
    | 'productPriceTerms'
    | 'variantFields'
    | 'variantParams'
    | 'approvedAmountEdit'
    | 'rejectionReason'
    | 'userSearchInput'
    | 'userWalletAdjust'
    | 'providerKillSwitch'
    | 'providerTimeoutRetries'
    | 'auditActionFilter'
    | 'allowCustomUsername'
    | 'initialStatus'
    | 'dataLimitResetStrategy'
    | 'hwidLimit'
    | 'graceDays'
    | 'graceGb'
    | 'trialSecondaryPlan'
    | 'tgAdminTarget'
    | 'tgAdminRole'
    | 'receiptSearch'
    | 'userFilter'
    | 'subUsernameInput'
    | 'sysLogLevel'
    | 'pnlHelp'
    | 'databaseHelp'
    | 'backupHelp'
    | 'ordersHelp'
    | 'ledgerHelp'
    | 'multiplierHelp'
    | 'calculatorHelp'
    | 'monitoringHelp'
    | 'securityIntro'
    | 'auditIntro'
    | 'docsAllSectionsLabel'
    | 'productSelectLabel'
    | 'walletDeltaLabel'
    | 'referralPercent'
    | 'referralMode'
    | 'referralMinReceipt',
    string
  >;
  marketing: Record<
    | 'subtabPromos'
    | 'subtabCampaigns'
    | 'createPromoTitle'
    | 'promoCodeLabel'
    | 'promoCodeTip'
    | 'discountTypeLabel'
    | 'discountTypeTip'
    | 'typePercent'
    | 'typeFixed'
    | 'discountValueLabel'
    | 'discountValueTip'
    | 'maxDiscountLabel'
    | 'maxDiscountTip'
    | 'minOrderLabel'
    | 'minOrderTip'
    | 'maxTotalLabel'
    | 'maxTotalTip'
    | 'maxUserLabel'
    | 'maxUserTip'
    | 'productScopeLabel'
    | 'productScopeTip'
    | 'allProductsOpt'
    | 'expiresDaysLabel'
    | 'expiresDaysTip'
    | 'optionalPlaceholder'
    | 'createPromoBtn'
    | 'editPromoTitle'
    | 'savePromoBtn'
    | 'restrictedUsersLabel'
    | 'restrictedUsersTip'
    | 'requiredReferrerLabel'
    | 'requiredReferrerTip'
    | 'startsAtDaysLabel'
    | 'flowScopeLabel'
    | 'flowAll'
    | 'flowNew'
    | 'flowRenewal'
    | 'firstOrderOnlyLabel'
    | 'promoNoteLabel'
    | 'restrictionsCol'
    | 'promoListTitle'
    | 'colCode'
    | 'colValue'
    | 'colUsage'
    | 'colTotalDiscount'
    | 'colStatus'
    | 'colActions'
    | 'activeBadge'
    | 'inactiveBadge'
    | 'disableBtn'
    | 'enableBtn'
    | 'deleteBtn'
    | 'campaignCreateTitle'
    | 'campTitleLabel'
    | 'campTitleTip'
    | 'campTitlePlaceholder'
    | 'audienceLabel'
    | 'audienceTip'
    | 'audAll'
    | 'audActive'
    | 'audNoOrders'
    | 'audTrialNoPurchase'
    | 'audHasWalletBalance'
    | 'audExpiringSoon3d'
    | 'audExpiredSubs'
    | 'ctaTypeLabel'
    | 'ctaTypeTip'
    | 'ctaNone'
    | 'ctaShop'
    | 'ctaUrl'
    | 'ctaLabelField'
    | 'ctaLabelTip'
    | 'ctaDefaultLabel'
    | 'ctaUrlField'
    | 'ctaUrlTip'
    | 'campMsgLabel'
    | 'campMsgTip'
    | 'htmlToolbarHint'
    | 'htmlPreviewTitle'
    | 'launchBtn'
    | 'launchOk'
    | 'refreshBtn'
    | 'campHistoryTitle'
    | 'colTitle'
    | 'colAudience'
    | 'colSentTotal'
    | 'colFailed'
    | 'colTime'
    | 'statusCompleted'
    | 'statusSending'
    | 'emptyPromos'
    | 'emptyCampaigns',
    string
  > & {
    audienceNames: Record<string, string>;
    htmlFormats: Record<
      'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'pre' | 'quote' | 'spoiler' | 'link' | 'clear' | 'linkPrompt',
      string
    >;
  };
  subscriptions: Record<
    | 'introTitle'
    | 'introText'
    | 'syncAllBtn'
    | 'syncAllDone'
    | 'searchLabel'
    | 'searchTip'
    | 'searchPlaceholder'
    | 'filterStatusLabel'
    | 'filterStatusTip'
    | 'filterProviderLabel'
    | 'filterProviderTip'
    | 'filterTypeLabel'
    | 'filterTypeTip'
    | 'statusAll'
    | 'statusActive'
    | 'statusOnHold'
    | 'statusExpired'
    | 'statusLimited'
    | 'statusDisabled'
    | 'providerAll'
    | 'providerSolid'
    | 'providerPasargad'
    | 'typeAll'
    | 'typeNormal'
    | 'typeTrial'
    | 'colId'
    | 'colOwner'
    | 'colConfig'
    | 'colProduct'
    | 'colUsage'
    | 'colExpiry'
    | 'colStatus'
    | 'colActions'
    | 'trialTag'
    | 'paidTag'
    | 'noLimit'
    | 'noExpiry'
    | 'inspectorTitle'
    | 'subUrlLabel'
    | 'lastSyncLabel'
    | 'neverSynced'
    | 'editLimitsTitle'
    | 'addGbLabel'
    | 'addGbTip'
    | 'addDaysLabel'
    | 'addDaysTip'
    | 'totalGbLabel'
    | 'totalGbTip'
    | 'totalDaysLabel'
    | 'totalDaysTip'
    | 'applyLimitsBtn'
    | 'limitsUpdated'
    | 'syncOneBtn'
    | 'enableBtn'
    | 'disableBtn'
    | 'resetUsageBtn'
    | 'revokeLinkBtn'
    | 'copyLinkBtn'
    | 'openOwnerBtn'
    | 'emptyList'
    | 'filterExpiryLabel'
    | 'expiryAny'
    | 'expiry24h'
    | 'expiry72h'
    | 'expiry7d'
    | 'filterUsageLabel'
    | 'usageAny'
    | 'usage50'
    | 'usage80'
    | 'usage95'
    | 'bulkSyncBtn'
    | 'bulkEnableBtn'
    | 'bulkDisableBtn'
    | 'bulkAdjustBtn'
    | 'sortByLabel'
    | 'sortNewest'
    | 'sortUsageDesc'
    | 'sortExpiryAsc'
    | 'totalTrafficUsed'
    | 'totalTrafficQuota'
    | 'providerBreakdownTitle'
    | 'totalRowsLabel'
    | 'sanaeiDiagTitle'
    | 'sanaeiLoadDiagBtn'
    | 'sanaeiOnlineBadge'
    | 'sanaeiOfflineBadge'
    | 'sanaeiAttachedInbounds'
    | 'sanaeiGroupLabel'
    | 'sanaeiFlowLabel'
    | 'sanaeiLimitIpLabel'
    | 'sanaeiLimitHwidLabel'
    | 'sanaeiAutoResetLabel'
    | 'sanaeiConnectedIpsTitle'
    | 'sanaeiClearIpsBtn'
    | 'sanaeiClearIpsOk'
    | 'sanaeiNoIps'
    | 'sanaeiHwidsTitle'
    | 'sanaeiNoHwids'
    | 'sanaeiBlockBtn'
    | 'sanaeiUnblockBtn'
    | 'sanaeiRemoveHwidBtn'
    | 'sanaeiBlockedTag'
    | 'sanaeiActiveTag'
    | 'sanaeiUsageHistoryTitle'
    | 'sanaeiLifetimeTotalLabel'
    | 'resendBtn'
    | 'resendOk'
    | 'rollbackRenewalBtn'
    | 'rollbackRenewalConfirm'
    | 'rollbackRenewalOk'
    | 'qrBtn',
    string
  > & {
    statuses: Record<string, string>;
  };
  docs: {
    title: string;
    subtitle: string;
    searchPlaceholder: string;
    sections: Array<{
      id: string;
      title: string;
      summary: string;
      items: Array<{
        name: string;
        meaning: string;
        example: string;
      }>;
    }>;
  };
}

export interface ProviderCapabilityItem {
  providerKey: string;
  adapterType?: 'solidlayer' | 'pasargad' | 'sanaei' | 'custom_http';
  displayName: string;
  customPackageStrategy: string;
  renewalStrategy: string;
  preservesSubscriptionUrlOnRenew: boolean;
  supportsResetLink?: boolean;
  supportsExternalReferenceLookup: boolean;
  planOptionField?: 'services' | 'group_ids' | 'inbound_ids';
  supportsAccountLifecycleFields?: boolean;
  fallbackNotes: string;
  killSwitch?: boolean;
  recentErrors?: Array<{ ts: number; code: string; message: string }>;
  circuit: { state: 'closed' | 'open' | 'half_open'; consecutiveFailures: number; openedUntilMs: number | null };
}

export interface ProviderExtendedTelemetry {
  panelVersion?: string | null;
  engineState?: string | null;
  engineVersion?: string | null;
  cpuPercent?: number | null;
  cpuCores?: number | null;
  memUsedBytes?: number | null;
  memTotalBytes?: number | null;
  diskUsedBytes?: number | null;
  diskTotalBytes?: number | null;
  uptimeSeconds?: number | null;
  onlineCount?: number | null;
  totalClients?: number | null;
  activeClients?: number | null;
  depletedClients?: number | null;
  expiringClients?: number | null;
  disabledClients?: number | null;
  inboundsCount?: number | null;
}

export interface CustomHttpEndpointUiSpec {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  bodyTemplate?: unknown;
}

export interface SafeProviderInstanceView {
  id: number;
  instanceKey: string;
  adapterType: 'solidlayer' | 'pasargad' | 'sanaei' | 'custom_http';
  displayName: string;
  baseUrl: string;
  config: {
    subscriptionBaseUrl?: string;
    subscriptionUrlTemplate?: string;
    panelGroup?: string;
    defaultInboundId?: number;
    defaultFlow?: string;
    notes?: string;
    extraHeaders?: Record<string, string>;
    customEndpoints?: Record<string, string>;
    defaultPricePerGbToman?: number;
    defaultCostPerGbToman?: number;
    customHttp?: {
      authMode?: 'bearer' | 'header' | 'query' | 'basic' | 'cookie_login' | 'token_login' | 'none';
      authHeaderName?: string;
      authQueryParam?: string;
      login?: { path?: string; usernameField?: string; passwordField?: string; tokenPath?: string };
      endpoints?: Record<string, CustomHttpEndpointUiSpec | undefined>;
      extractors?: Record<string, string>;
      subscriptionUrlTemplate?: string;
    };
  };
  isEnabled: boolean;
  sortOrder: number;
  credentialStatus: {
    hasApiKey: boolean;
    hasUsernamePassword: boolean;
    usernameHint: string | null;
    apiKeyHint: string | null;
  };
  createdAt: number;
  updatedAt: number;
}

export interface SetupChecklistPayload {
  steps: Array<{
    key: 'identity' | 'apis' | 'catalog' | 'payments' | 'channels' | 'trial';
    done: boolean;
    targetSubtab: string;
  }>;
  completedCount: number;
  totalCount: number;
  isReady: boolean;
  advisories?: Array<{
    key: 'zero_cost_variants' | 'default_brand_name';
    active: boolean;
    count?: number;
    currentValue?: string | null;
    targetSubtab: string;
  }>;
  counts: {
    panelsCount: number;
    enabledPanelsCount: number;
    productsCount: number;
    variantsCount: number;
    cardsCount: number;
  };
  effectiveBrand: {
    brandName: string;
    brandTitle: string;
    usernamePrefix: string;
  };
}

export interface SanaeiClientDiagnostics {
  email: string;
  inboundIds: number[];
  isOnline: boolean;
  connectedIps: string[];
  hwids: Array<{
    id: number | string;
    hwid: string;
    deviceOs?: string;
    deviceModel?: string;
    blocked?: boolean;
    createdAt?: string | number;
    lastSeenAt?: string | number;
  }>;
  usageHistory: {
    email: string;
    totalUp: number;
    totalDown: number;
    total: number;
    snapshots: Array<Record<string, unknown>>;
    changes: Array<Record<string, unknown>>;
  } | null;
  limitIp: number;
  limitHwid: number;
  group: string;
  flow: string;
  autoResetDays: number;
}

export interface TelegramAdminEntry {
  id: number;
  telegramUserId: number | null;
  username: string | null;
  displayName: string | null;
  role: 'admin' | 'super_admin';
  isActive: number;
  addedBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SystemLogEntry {
  id: number;
  level: 'info' | 'warn' | 'error';
  module: string;
  message: string;
  metaJson: string;
  reqId: string | null;
  userId: number | null;
  orderId: number | null;
  providerKey: string | null;
  createdAt: number;
}

export interface ReceiptImpactSummary {
  receiptId: number;
  purpose: 'wallet_topup' | 'order_payment';
  status: string;
  instantProvisioned: boolean;
  provisionalWalletCreditToman: number;
  userWalletBalance: number;
  userInstantBlocked: boolean;
  enforcementStatus: string;
  duplicates: {
    duplicateImageReceiptIds: number[];
    duplicateRefReceiptIds: number[];
    hasDuplicate: boolean;
  };
  linkedOrder: {
    id: number;
    orderType: string;
    status: string;
    amountToman: number;
    isProvisional: boolean;
    canRollbackRenewal: boolean;
  } | null;
  linkedSubscription: {
    id: number;
    providerKey: string;
    upstreamId: string;
    label: string;
    status: string;
    usedBytes: number;
    totalBytes: number;
    expiresAtMs: number | null;
    supersededBySubscriptionId: number | null;
  } | null;
  downstreamWalletOrders: Array<{
    orderId: number;
    orderType: string;
    amountToman: number;
    status: string;
    subscriptionId: number | null;
    subscriptionStatus: string | null;
  }>;
  savedEnforcement: Record<string, unknown> | null;
}

export interface EnforceRejectedResult {
  enforcementStatus: 'auto_revoked' | 'manual_pending';
  disabledSubscriptionIds: number[];
  rolledBackSubscriptionIds: number[];
  clawedBackWalletToman: number;
  remainingUnrecoveredToman: number;
  ambiguousReasons: string[];
  errors: string[];
}

export interface AdminReceiptRow {
  receipt: {
    id: number;
    userId: number;
    orderId?: number | null;
    purpose: 'wallet_topup' | 'order_payment';
    amountToman: number;
    approvedAmountToman?: number | null;
    cardNumberSnapshot?: string | null;
    cardHolderSnapshot?: string | null;
    referenceCode: string | null;
    rejectionReason?: string | null;
    imagePath: string | null;
    imageSha256?: string | null;
    instantProvisioned?: number;
    provisionalWalletCreditToman?: number;
    enforcementStatus?: 'none' | 'auto_revoked' | 'manual_pending' | 'manual_resolved';
    enforcementSummaryJson?: string | null;
    status: 'pending' | 'approved' | 'rejected';
    archiveStatus: 'not_queued' | 'disabled' | 'pending' | 'archived' | 'failed';
    archiveChannelId: string | null;
    archiveMessageId: number | null;
    archiveAttempts: number;
    archiveError: string | null;
    createdAt: number;
  };
  username: string | null;
  firstName: string | null;
  walletBalance?: number;
  instantDeliveryBlocked?: number;
  orderType?: string | null;
  orderProviderKey?: string | null;
  orderDays?: number | null;
  orderGb?: number | null;
  orderDesiredUsername?: string | null;
  orderStatus?: string | null;
  orderIsProvisional?: number | null;
  duplicates?: {
    duplicateImageReceiptIds: number[];
    duplicateRefReceiptIds: number[];
    hasDuplicate: boolean;
  };
}

export interface AdminSubscriptionRow {
  subscription: {
    id: number;
    userId: number;
    orderId: number;
    productId: number | null;
    providerKey: string;
    upstreamId: string;
    label: string;
    subscriptionUrl: string;
    isTrial: number;
    cachedStatus: string;
    cachedUsedBytes: number;
    cachedTotalBytes: number;
    cachedExpiresAt: number | null;
    lastSyncedAt?: number | null;
    createdAt: number;
  };
  username: string | null;
  firstName: string | null;
  telegramId?: number | null;
  productName?: string | null;
}

export interface BankCardEntry {
  id: number;
  label: string;
  cardNumber: string;
  cardHolder: string;
  dailyCapToman: number;
  usedTodayToman: number;
  isActive: boolean;
  sortOrder: number;
  lastAssignedAt: number;
}

export interface SubsystemCheckResult {
  key: string;
  label: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface MonitoringDashboard {
  overallOk?: boolean;
  checkedAt?: number;
  subsystems?: SubsystemCheckResult[];
  latestSnapshots: Array<{
    id: number;
    dayKey: string;
    overallOk: boolean;
    subsystems: SubsystemCheckResult[];
    checkedAt: number;
  }>;
  incidents: Array<{
    id: number;
    subsystem: string;
    severity: string;
    message: string;
    resolvedAt: number | null;
    createdAt: number;
  }>;
}

export interface AdminProduct {
  id: number;
  name: string;
  description: string;
  providerKey: string;
  pricingMode: 'fixed_variants' | 'custom_builder' | 'both';
  minDays: number;
  maxDays: number;
  daysStep: number;
  minGb: number;
  maxGb: number;
  gbStep: number;
  customBasePriceToman: number;
  customPricePerDayToman: number;
  customPricePerGbToman: number;
  ownCustomPricePerGbToman?: number;
  usePanelPricing?: boolean;
  costMode?: 'inherit_panel' | 'per_gb' | 'fixed';
  costPricePerGbToman?: number;
  costPriceToman?: number;
  effectiveCostPerGbToman?: number;
  effectiveCostFixedToman?: number;
  panelDefaultPricePerGbToman?: number;
  panelDefaultCostPerGbToman?: number;
  providerConfig: Record<string, unknown>;
  prePurchaseMessageFa?: string;
  deliveryMessageFa?: string;
  allowInstantDelivery?: boolean;
  sortOrder: number;
  isActive: boolean;
  variants: Array<{
    id: number;
    productId: number;
    name: string;
    trafficGb: number;
    durationDays: number;
    priceToman: number;
    rawPriceToman?: number;
    inheritPrice?: boolean;
    costPriceToman?: number;
    rawCostPriceToman?: number;
    inheritCost?: boolean;
    upstreamParams: Record<string, unknown>;
    isActive: boolean;
  }>;
}

export interface PanelPricingSummary {
  displayName: string;
  defaultPricePerGbToman: number;
  defaultCostPerGbToman: number;
}

export interface AdminUserListItem {
  id: number;
  username: string | null;
  firstName: string | null;
  lastName?: string | null;
  walletBalance: number;
  isBanned: number;
  banReason?: string | null;
  referralCode?: string | null;
  referredByUserId?: number | null;
  botBlockedAt?: number | null;
  instantDeliveryBlocked?: number;
  instantTrustNote?: string | null;
  createdAt: number;
  isTelegramAdmin?: boolean;
  ordersCount?: number;
  completedOrdersCount?: number;
  totalSpentToman?: number;
  awaitingReceiptCount?: number;
  approvedReceiptsCount?: number;
  rejectedReceiptsCount?: number;
  pendingInstantCount?: number;
  totalSubsCount?: number;
  activeSubsCount?: number;
  invitedCount?: number;
  hasActiveTrial?: boolean;
  providersUsed?: string[];
}

export interface AdminOrderListRow {
  order: {
    id: number;
    userId: number;
    orderType: string;
    paymentMethod: string;
    providerKey: string;
    productId: number | null;
    variantId: number | null;
    requestedDays: number | null;
    requestedGb: number | null;
    desiredUsername: string | null;
    amountToman: number;
    discountToman: number;
    status: string;
    provisionAttempts: number;
    lastError: string | null;
    deliveredToUserAt: number | null;
    createdAt: number;
    updatedAt: number;
    completedAt: number | null;
  };
  username: string | null;
  firstName: string | null;
  productName: string | null;
  variantName: string | null;
  receiptId: number | null;
  receiptStatus: string | null;
  hasReceiptImage: boolean;
}

export interface AdminOrderDetailPayload {
  order: AdminOrderListRow['order'] & {
    cardNumberSnapshot?: string | null;
    cardHolderSnapshot?: string | null;
    targetSubscriptionId?: number | null;
  };
  user: {
    id: number;
    username: string | null;
    firstName: string | null;
    lastName: string | null;
    walletBalance: number;
    isBanned: boolean;
  };
  productName: string | null;
  variantName: string | null;
  variantTrafficGb: number | null;
  variantDurationDays: number | null;
  receipt: {
    id: number;
    purpose: string;
    amountToman: number;
    approvedAmountToman: number | null;
    referenceCode: string | null;
    cardNumberSnapshot: string | null;
    cardHolderSnapshot: string | null;
    status: string;
    rejectionReason: string | null;
    hasImage: boolean;
    reviewedAt: number | null;
    createdAt: number;
  } | null;
  walletTransactions: Array<{
    id: number;
    type: string;
    amountToman: number;
    balanceAfter: number;
    note: string | null;
    createdAt: number;
  }>;
  subscription: {
    id: number;
    upstreamId: string;
    label: string;
    subscriptionUrl: string;
    cachedStatus: string | null;
  } | null;
}

export interface AdminUserMessageRow {
  id: number;
  userId: number;
  kind: string;
  method: string;
  text: string;
  deliveryStatus: 'sent' | 'failed';
  telegramMessageId: number | null;
  errorMessage: string | null;
  createdAt: number;
}

export interface AdminTransactionRow {
  id: number;
  userId: number;
  type: string;
  amountToman: number;
  balanceAfter: number;
  referenceType: string | null;
  referenceId: number | null;
  note: string | null;
  createdByAdminId: number | null;
  createdAt: number;
  username: string | null;
  firstName: string | null;
}

export interface ComprehensiveAnalytics {
  window: string;
  excludeAdmins: boolean;
  dailySeries: Array<{
    dayKey: string;
    revenueToman: number;
    costToman: number;
    profitToman: number;
    discountsToman: number;
    commissionsToman: number;
    ordersCount: number;
    newUsersCount: number;
    topupsToman: number;
    approvedReceiptsCount?: number;
    rejectedReceiptsCount?: number;
  }>;
  userAnalytics: {
    totalUsers: number;
    newUsers7d: number;
    newUsers30d: number;
    payingUsersCount: number;
    repeatBuyersCount: number;
    trialOnlyUsersCount: number;
    activeSubUsersCount: number;
    bannedUsers: number;
    botBlockedUsers: number;
    conversionRatePct: number;
    totalWalletLiabilityToman: number;
    adminWalletLiabilityToman?: number;
    allUsersWalletLiabilityToman?: number;
    topSpenders: Array<{
      userId: number;
      username: string | null;
      firstName: string | null;
      ordersCount: number;
      spentToman: number;
    }>;
    topReferrers: Array<{
      userId: number;
      username: string | null;
      invitedCount: number;
      commissionToman: number;
    }>;
  };
  financialAnalytics: {
    ordersCount: number;
    grossRevenueToman: number;
    estimatedCostToman: number;
    zeroCostVariantsCount?: number;
    promoDiscountsToman: number;
    referralCommissionsToman: number;
    netProfitToman: number;
    marginPercent: number;
    provisionalPendingCount?: number;
    provisionalPendingToman?: number;
    rejectedReceiptsCount?: number;
    rejectedReceiptsToman?: number;
    fraudClawbackToman?: number;
    byPaymentMethod: Record<string, number>;
    byOrderType: Record<string, number>;
    topProducts: Array<{
      productId: number;
      name: string;
      ordersCount: number;
      revenueToman: number;
    }>;
  };
  panelAnalytics: Array<{
    providerKey: string;
    totalOrders: number;
    completedOrders: number;
    failedOrders: number;
    successRatePct: number;
    revenueToman: number;
    costToman: number;
    discountsToman: number;
    profitToman: number;
    activeSubs: number;
    onHoldSubs: number;
    expiredSubs: number;
    limitedSubs: number;
    disabledSubs: number;
    trialSubs: number;
  }>;
}

export interface DatabaseAnalyticsPayload {
  journalMode: string;
  pageCount: number;
  pageSize: number;
  freelistCount: number;
  dbFileBytes: number;
  walFileBytes: number;
  totalTables: number;
  totalIndexes: number;
  totalRows: number;
  tables: Array<{
    name: string;
    rowCount: number;
    indexCount: number;
    indexes: string[];
  }>;
}

export interface BackupDiagnosticsPayload {
  backupDir: string | null;
  scannedDirs?: string[];
  permissionWarnings?: string[];
  lastStatus: Record<string, unknown> | null;
  latestRestorable?: string | null;
  files: Array<{
    name: string;
    category: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual';
    sizeBytes: number;
    modifiedAtMs: number;
    restorable?: boolean;
  }>;
  totalFiles: number;
  totalBackupBytes: number;
  liveDatabase: {
    dbFileBytes: number;
    walFileBytes: number;
    totalRows: number;
    tables: Array<{ name: string; rowCount: number }>;
  };
}

export interface BackupRestoreResponse {
  ok: true;
  sourceType: 'latest' | 'file' | 'upload';
  sourceName: string;
  preRestoreBackupPath: string | null;
  rebuiltToLatestBuild: true;
  migrationsBefore: number;
  migrationsAfter: number;
  migrationsApplied: number;
  swapScheduled: boolean;
  counts: {
    users: number;
    orders: number;
    subscriptions: number;
    products: number;
    panels: number;
    transactions: number;
    userMessages: number;
  };
}

async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const method = (init?.method ?? 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    headers.set('X-Requested-With', 'fetch');
    if (memoryCsrfToken) {
      headers.set('X-CSRF-Token', memoryCsrfToken);
    }
  }
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  if (init?.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`/api/admin${path}`, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as {
    csrfToken?: string;
    error?: string | { message?: string };
  };
  if (!res.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : data.error && typeof data.error === 'object'
          ? data.error.message
          : undefined;
    throw new Error(msg || `HTTP ${res.status}`);
  }
  if (typeof data.csrfToken === 'string') {
    memoryCsrfToken = data.csrfToken;
  }
  return data as T;
}

export interface AdminMetricsState {
  totalUsers: number;
  activeSubscriptions: number;
  totalRevenueToman: number;
  pendingReceipts: number;
  payingUsersCount: number;
  averagePurchasePerPayingUserToman: number;
  excludedAdminPurchases?: boolean;
  provisionalPendingCount?: number;
  provisionalPendingToman?: number;
  manualPendingCount?: number;
  rejectedReceipts7d?: number;
  totalReviewedReceipts7d?: number;
  expiringSoon24hCount?: number;
  highUsage85Count?: number;
  totalWalletLiabilityToman?: number;
  revenueBreakdown?: {
    grossRevenueToman: number;
    customerRevenueToman: number;
    adminRevenueToman: number;
    walletOrderRevenueToman: number;
    directReceiptRevenueToman: number;
    walletTopupApprovedToman: number;
    todayRevenueToman: number;
    monthRevenueToman: number;
    adminUsersCount: number;
  };
}

export interface SystemUpdateStatus {
  currentVersion: string;
  gitCommit: string;
  gitBranch: string;
  repoSlug: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  updateAvailable: boolean;
  updaterMode: 'systemd_path' | 'manual_cli';
  updateState: 'idle' | 'queued' | 'running' | 'completed' | 'failed';
  updateMessage: string | null;
  checkedAt: number;
  checkError: string | null;
  manualCommand: string;
  totalInstalls?: number | null;
  totalReleaseDownloads?: number | null;
}

export type LoginResponse =
  | { totpRequired: true; challengeToken: string }
  | {
      admin: { id: number; username: string; totpEnabled: boolean };
      csrfToken: string;
      uiCopy: AdminUiCopy;
      appVersion?: string;
    };

export interface PromoBannersConfig {
  activeBannerId: 'neon' | 'luxury' | 'light' | 'minimal' | 'promo' | 'clean' | 'custom';
  adminPromoCaption: string;
  adminPromoButtonLabel: string;
  referralTwoMessageMode: boolean;
  referralBannerId: 'same' | 'neon' | 'luxury' | 'light' | 'minimal' | 'promo' | 'clean' | 'custom';
  referralStatsTemplate: string;
  referralForwardCaption: string;
  referralForwardButtonLabel: string;
  bannerOverrides: Record<string, { caption?: string; buttonLabel?: string }>;
}

export const adminApi = {
  sessionStatus() {
    return adminFetch<
      | { authenticated: false }
      | {
          authenticated: true;
          admin: { id: number; username: string; totpEnabled: boolean };
          csrfToken: string;
          uiCopy: AdminUiCopy;
          appVersion?: string;
        }
    >('/session-status');
  },
  me() {
    return adminFetch<{
      admin: { id: number; username: string; totpEnabled: boolean };
      csrfToken: string;
      uiCopy: AdminUiCopy;
      appVersion?: string;
    }>('/me');
  },
  login(username: string, password: string) {
    return adminFetch<LoginResponse>('/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },
  loginTotp(challengeToken: string, code: string) {
    return adminFetch<{
      admin: { id: number; username: string; totpEnabled: boolean };
      csrfToken: string;
      uiCopy: AdminUiCopy;
      appVersion?: string;
    }>('/login/totp', {
      method: 'POST',
      body: JSON.stringify({ challengeToken, code }),
    });
  },
  logout() {
    return adminFetch<{ ok: boolean }>('/logout', { method: 'POST' });
  },
  logoutAll() {
    return adminFetch<{ ok: boolean; revokedCount: number }>('/logout-all', { method: 'POST' });
  },
  setupTotp() {
    return adminFetch<{ secretBase32: string; otpauthUri: string; qrSvg: string }>(
      '/security/totp/setup',
      { method: 'POST' },
    );
  },
  enableTotp(code: string) {
    return adminFetch<{ enabled: boolean; recoveryCodes: string[] }>('/security/totp/enable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },
  disableTotp(password: string, code: string) {
    return adminFetch<{ disabled: boolean }>('/security/totp/disable', {
      method: 'POST',
      body: JSON.stringify({ password, code }),
    });
  },
  changePassword(currentPassword: string, newPassword: string) {
    return adminFetch<{ changed: boolean }>('/security/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },
  getSessions() {
    return adminFetch<{
      sessions: Array<{
        sessionIdPrefix: string;
        sessionId: string;
        ipAddress: string | null;
        userAgent: string | null;
        createdAt: number;
        lastActivityAt: number;
        expiresAt: number;
        isCurrent: boolean;
      }>;
    }>('/sessions');
  },
  getLoginAttempts(limit = 50) {
    return adminFetch<{
      attempts: Array<{
        id: number;
        ipAddress: string;
        username: string;
        attemptedAt: number;
        succeeded: number;
      }>;
    }>(`/security/login-attempts?limit=${limit}`);
  },
  revokeSession(sessionId: string) {
    return adminFetch<{ revoked: boolean }>(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },
  runBackup(mode: 'verify' | 'archive' = 'verify') {
    return adminFetch<{ ok: boolean; sizeBytes: number; integrity: string; archivedToChannel: boolean }>(
      `/system/backup?mode=${mode}`,
      { method: 'POST' },
    );
  },
  runOrderAssurance() {
    return adminFetch<{
      report: {
        stuckRecovered: number;
        retried: number;
        recovered: number;
        delivered: number;
        skippedUnhealthy: number;
        failed: number;
      };
    }>('/orders/assurance/run', { method: 'POST' });
  },
  getFinancialPnl(window: 'today' | '7d' | '30d' | 'all' = '30d', excludeAdmins = false) {
    return adminFetch<{
      pnl: {
        window: string;
        excludeAdmins: boolean;
        grossRevenueToman: number;
        estimatedCostToman: number;
        promoDiscountsToman: number;
        referralCommissionsToman: number;
        netMarginToman: number;
        byProvider: Array<{
          providerKey: string;
          ordersCount: number;
          revenueToman: number;
          costToman: number;
          discountToman: number;
        }>;
      };
    }>(`/metrics/pnl?window=${window}&excludeAdmins=${excludeAdmins ? 'true' : 'false'}`);
  },
  getMetrics(excludeAdmins = false) {
    const qs = excludeAdmins ? '?excludeAdmins=true' : '';
    return adminFetch<{
      metrics: AdminMetricsState;
      failedOrders: Array<{
        order: { id: number; userId: number; orderType: string; amountToman: number; lastError: string | null };
        username: string | null;
      }>;
      failedArchiveCount: number;
    }>(`/metrics${qs}`);
  },
  getProviders(opts?: { quick?: boolean; fresh?: boolean }) {
    const qs = opts?.quick ? '?quick=1' : opts?.fresh ? '?fresh=1' : '';
    return adminFetch<{
      providers: ProviderCapabilityItem[];
      health: Record<
        string,
        {
          ok: boolean;
          latencyMs: number;
          detail?: string;
          killSwitch?: boolean;
          recentErrors?: Array<{ ts: number; code: string; message: string }>;
        }
      >;
      options: Record<string, Array<{ id: number | string; name: string }>>;
      resellerStats?: Record<
        string,
        {
          username: string;
          role?: string | null;
          status?: string | null;
          activeCount?: number | null;
          limitCount?: number | null;
          usedBytes?: number | null;
          limitBytes?: number | null;
        } | null
      >;
      extendedTelemetry?: Record<string, ProviderExtendedTelemetry | null>;
      controls?: Record<string, { killSwitch: boolean; timeoutMs: number; maxRetries: number }>;
    }>(`/providers${qs}`);
  },
  getComprehensiveAnalytics(window: 'today' | '7d' | '30d' | 'all' = '30d', excludeAdmins = false) {
    return adminFetch<{ analytics: ComprehensiveAnalytics }>(
      `/analytics?window=${window}&excludeAdmins=${excludeAdmins ? 'true' : 'false'}`,
    );
  },
  getDatabaseAnalytics() {
    return adminFetch<{ database: DatabaseAnalyticsPayload }>('/system/database');
  },
  getBackupDiagnostics() {
    return adminFetch<{ backups: BackupDiagnosticsPayload }>('/system/backups');
  },
  restoreLatestBackup() {
    return adminFetch<BackupRestoreResponse>('/system/backups/restore-latest', { method: 'POST' });
  },
  restoreBackupFile(fileName: string) {
    return adminFetch<BackupRestoreResponse>('/system/backups/restore-file', {
      method: 'POST',
      body: JSON.stringify({ fileName }),
    });
  },
  uploadAndRestoreBackup(file: File) {
    const fd = new FormData();
    fd.append('file', file);
    return adminFetch<BackupRestoreResponse>('/system/backups/restore-upload', {
      method: 'POST',
      body: fd,
    });
  },
  getMigrationStatus() {
    return adminFetch<{
      runtime: 'vps' | 'cloudflare';
      totalRows: number;
      tableCounts: Record<string, number>;
      receiptBlobsCount: number;
      receiptsBytes: number;
      dbSizeBytes: number;
      supportsDirectCloudflareSync: boolean;
    }>('/system/migration/status');
  },
  getMigrationExportUrl(includeReceipts = true) {
    return `/api/admin/system/migration/export-d1?includeReceipts=${includeReceipts ? 'true' : 'false'}`;
  },
  uploadD1MigrationSql(file: File) {
    const fd = new FormData();
    fd.append('file', file);
    return adminFetch<BackupRestoreResponse & { extractedReceiptBlobs?: number; statementsApplied?: number }>(
      '/system/migration/import-d1',
      { method: 'POST', body: fd },
    );
  },
  pushToCloudflare(body: { accountId: string; databaseId: string; apiToken: string; includeReceipts?: boolean }) {
    return adminFetch<{
      ok: true;
      databaseId: string;
      tableCounts: Record<string, number>;
      receiptBlobsCount: number;
      statementCount: number;
    }>('/system/migration/push-to-cloudflare', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  pullFromCloudflare(body: { accountId: string; databaseId: string; apiToken: string }) {
    return adminFetch<BackupRestoreResponse & { extractedReceiptBlobs?: number }>(
      '/system/migration/pull-from-cloudflare',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  getPanels() {
    return adminFetch<{ panels: SafeProviderInstanceView[] }>('/panels');
  },
  createPanel(body: Record<string, unknown>) {
    return adminFetch<{ panel: SafeProviderInstanceView }>('/panels', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  updatePanel(id: number, body: Record<string, unknown>) {
    return adminFetch<{ panel: SafeProviderInstanceView }>(`/panels/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },
  applyPanelPricing(id: number, body: { applyPrice?: boolean; applyCost?: boolean }) {
    return adminFetch<{ ok: boolean; result: { providerKey: string; updatedProducts: number; updatedVariants: number } }>(
      `/panels/${id}/apply-pricing`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  deletePanel(id: number) {
    return adminFetch<{ deleted: boolean }>(`/panels/${id}`, { method: 'DELETE' });
  },
  testPanel(id: number) {
    return adminFetch<{
      result: {
        ok: boolean;
        latencyMs: number;
        detail: string;
        optionsCount: number;
        options: Array<{ id: number | string; name: string }>;
        resellerStats: Record<string, unknown> | null;
        extendedTelemetry: ProviderExtendedTelemetry | null;
        discoveredSubscriptionBaseUrl?: string;
      };
    }>(`/panels/${id}/test`, { method: 'POST' });
  },
  probePanel(body: Record<string, unknown>) {
    return adminFetch<{
      result: {
        ok: boolean;
        latencyMs: number;
        detail: string;
        optionsCount: number;
        options: Array<{ id: number | string; name: string }>;
        resellerStats: Record<string, unknown> | null;
        extendedTelemetry: ProviderExtendedTelemetry | null;
        discoveredSubscriptionBaseUrl?: string;
      };
    }>('/panels/probe', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  restartPanelCore(id: number) {
    return adminFetch<{ ok: boolean }>(`/panels/${id}/sanaei/restart-core`, { method: 'POST' });
  },
  backupPanelTelegram(id: number) {
    return adminFetch<{ ok: boolean }>(`/panels/${id}/sanaei/backup-tg`, { method: 'POST' });
  },
  executePanelEndpoint(
    id: number,
    body: {
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      headers?: Record<string, string>;
      body?: unknown;
    },
  ) {
    return adminFetch<{
      result: {
        ok: boolean;
        status: number;
        latencyMs: number;
        headers: Record<string, string>;
        body: unknown;
        rawText: string;
      };
    }>(`/panels/${id}/execute-endpoint`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getSetupChecklist() {
    return adminFetch<{ checklist: SetupChecklistPayload }>('/setup-checklist');
  },
  controlProvider(
    key: string,
    patch: { killSwitch?: boolean; timeoutMs?: number; maxRetries?: number },
  ) {
    return adminFetch<{
      providerKey: string;
      control: { killSwitch: boolean; timeoutMs: number; maxRetries: number };
      controls: Record<string, { killSwitch: boolean; timeoutMs: number; maxRetries: number }>;
    }>(`/providers/${encodeURIComponent(key)}/control`, {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },
  getMonitoring() {
    return adminFetch<MonitoringDashboard>('/monitoring');
  },
  runMonitoring() {
    return adminFetch<MonitoringDashboard>('/monitoring/run', { method: 'POST' });
  },
  checkUpstreamHealth() {
    return adminFetch<{ ok: boolean; error?: string }>('/upstream/health');
  },
  getAuditLogs(limit = 50, offset = 0, action?: string) {
    const q = action?.trim() ? `&action=${encodeURIComponent(action.trim())}` : '';
    return adminFetch<{
      logs: Array<{
        id: number;
        adminUserId: number | null;
        action: string;
        targetType: string | null;
        targetId: string | null;
        ipAddress: string | null;
        payloadJson: string;
        createdAt: number;
      }>;
    }>(`/audit-logs?limit=${limit}&offset=${offset}${q}`);
  },
  retryOrder(orderId: number, desiredUsername?: string) {
    return adminFetch<{ outcome: string }>(`/orders/${orderId}/retry`, {
      method: 'POST',
      body: JSON.stringify(desiredUsername?.trim() ? { desiredUsername: desiredUsername.trim() } : {}),
    });
  },
  refundOrder(orderId: number) {
    return adminFetch<{ outcome: string }>(`/orders/${orderId}/refund`, { method: 'POST' });
  },
  getOrders(
    params: {
      status?: string;
      orderType?: string;
      paymentMethod?: string;
      providerKey?: string;
      userId?: number;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.orderType) qs.set('orderType', params.orderType);
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    if (params.providerKey) qs.set('providerKey', params.providerKey);
    if (params.userId) qs.set('userId', String(params.userId));
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<{
      orders: AdminOrderListRow[];
      counts: Record<string, number>;
    }>(`/orders${suffix}`);
  },
  getOrderDetail(orderId: number) {
    return adminFetch<{ detail: AdminOrderDetailPayload }>(`/orders/${orderId}`);
  },
  resendOrder(orderId: number) {
    return adminFetch<{ sent: boolean }>(`/orders/${orderId}/resend`, { method: 'POST' });
  },
  dismissOrder(orderId: number, reason: string) {
    return adminFetch<{ ok: boolean }>(`/orders/${orderId}/dismiss`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  getTransactions(
    params: {
      q?: string;
      category?: 'all' | 'deposits' | 'in_app';
      type?: string;
      userId?: number;
      minAmount?: number;
      maxAmount?: number;
      dateFromMs?: number;
      dateToMs?: number;
      sortBy?: 'newest' | 'amount_desc' | 'amount_asc';
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.type) qs.set('type', params.type);
    if (params.userId) qs.set('userId', String(params.userId));
    if (params.minAmount) qs.set('minAmount', String(params.minAmount));
    if (params.maxAmount) qs.set('maxAmount', String(params.maxAmount));
    if (params.dateFromMs) qs.set('dateFromMs', String(params.dateFromMs));
    if (params.dateToMs) qs.set('dateToMs', String(params.dateToMs));
    if (params.sortBy && params.sortBy !== 'newest') qs.set('sortBy', params.sortBy);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<{
      transactions: AdminTransactionRow[];
      summary: {
        totalCount: number;
        totalCreditsToman: number;
        totalDebitsToman: number;
        totalTopupsToman: number;
        totalCommissionsToman: number;
        totalRefundsToman: number;
        totalClawbacksToman?: number;
        netFlowToman: number;
        byType?: Array<{
          type: string;
          txCount: number;
          sumAmountToman: number;
          absAmountToman: number;
        }>;
      };
    }>(`/transactions${suffix}`);
  },
  deleteTransaction(id: number, adjustBalance = false) {
    return adminFetch<{ deleted: boolean; txId: number; balanceAfter: number | null }>(
      `/transactions/${id}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ adjustBalance }),
      },
    );
  },
  getReceipts(status?: string, q?: string, instantFilter?: 'instant_pending' | 'manual_pending') {
    const qs = new URLSearchParams();
    if (status && status !== 'all') qs.set('status', status);
    if (q?.trim()) qs.set('q', q.trim());
    if (instantFilter) qs.set('instantFilter', instantFilter);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<{
      receipts: AdminReceiptRow[];
      counts?: {
        pending: number;
        approved: number;
        rejected: number;
        instantPending?: number;
        manualPending?: number;
        all: number;
      };
    }>(`/receipts${suffix}`);
  },
  getReceiptImpact(id: number) {
    return adminFetch<{ impact: ReceiptImpactSummary }>(`/receipts/${id}/impact`);
  },
  enforceReceipt(
    id: number,
    body: { mode: 'auto_revoke' | 'manual_resolved'; restrictUserInstant?: boolean; note?: string },
  ) {
    return adminFetch<{
      ok: boolean;
      enforcement?: EnforceRejectedResult;
      receipt?: AdminReceiptRow['receipt'];
    }>(`/receipts/${id}/enforce`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  batchApproveReceipts(receiptIds: number[]) {
    return adminFetch<{
      total: number;
      approved: number;
      skipped: number;
      failed: number;
      results: Array<{ receiptId: number; outcome: string; provisioningOutcome?: string }>;
    }>('/receipts/batch-approve', {
      method: 'POST',
      body: JSON.stringify({ receiptIds }),
    });
  },
  getSystemLogs(params: { level?: string; q?: string; limit?: number; offset?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.level && params.level !== 'all') qs.set('level', params.level);
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<{
      logs: SystemLogEntry[];
      counts: { info: number; warn: number; error: number };
    }>(`/system-logs${suffix}`);
  },
  getTelegramAdmins() {
    return adminFetch<{ admins: TelegramAdminEntry[] }>('/telegram-admins');
  },
  addTelegramAdmin(target: string, role: 'admin' | 'super_admin') {
    return adminFetch<{ admin: TelegramAdminEntry }>('/telegram-admins', {
      method: 'POST',
      body: JSON.stringify({ target, role }),
    });
  },
  removeTelegramAdmin(id: number) {
    return adminFetch<{ deleted: boolean }>(`/telegram-admins/${id}`, { method: 'DELETE' });
  },
  getSubscriptions(
    params: {
      q?: string;
      providerKey?: string;
      status?: string;
      isTrial?: boolean;
      userId?: number;
      expiryWindowHours?: number;
      minUsagePercent?: number;
      sortBy?: 'newest' | 'usage_desc' | 'expiry_asc';
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.providerKey) qs.set('providerKey', params.providerKey);
    if (params.status) qs.set('status', params.status);
    if (typeof params.isTrial === 'boolean') qs.set('isTrial', String(params.isTrial));
    if (params.userId) qs.set('userId', String(params.userId));
    if (params.expiryWindowHours) qs.set('expiryWindowHours', String(params.expiryWindowHours));
    if (params.minUsagePercent) qs.set('minUsagePercent', String(params.minUsagePercent));
    if (params.sortBy && params.sortBy !== 'newest') qs.set('sortBy', params.sortBy);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return adminFetch<{
      subscriptions: AdminSubscriptionRow[];
      totalMatched?: number;
      summary?: {
        total: number;
        active: number;
        onHold: number;
        expired: number;
        limited: number;
        disabled: number;
        trial: number;
        expiringSoon3d: number;
        highUsage80: number;
        totalUsedBytes: number;
        totalAllocatedBytes: number;
        byProvider: Array<{
          providerKey: string;
          total: number;
          active: number;
          usedBytes: number;
          allocatedBytes: number;
        }>;
      };
    }>(`/subscriptions${suffix}`);
  },
  bulkSubscriptions(body: {
    ids: number[];
    action: 'sync' | 'enable' | 'disable' | 'adjust';
    addDays?: number;
    addGb?: number;
  }) {
    return adminFetch<{
      total: number;
      succeeded: number;
      failed: number;
      errors: Array<{ id: number; message: string }>;
    }>('/subscriptions/bulk', { method: 'POST', body: JSON.stringify(body) });
  },
  syncAllSubscriptions() {
    return adminFetch<{
      total: number;
      synced: number;
      failed: number;
      errors: Array<{ id: number; upstreamId: string; message: string }>;
    }>('/subscriptions/sync-all', { method: 'POST' });
  },
  updateSubscriptionLimits(
    id: number,
    patch: {
      totalGb?: number;
      addGb?: number;
      totalDays?: number;
      addDays?: number;
      note?: string;
    },
  ) {
    return adminFetch<{ subscription: AdminSubscriptionRow['subscription'] }>(`/subscriptions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  syncSubscription(id: number) {
    return adminFetch<{ subscription: AdminSubscriptionRow['subscription'] }>(`/subscriptions/${id}/sync`, {
      method: 'POST',
    });
  },
  toggleSubscription(id: number, enabled: boolean) {
    return adminFetch<{ subscription: AdminSubscriptionRow['subscription'] }>(`/subscriptions/${id}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },
  resetSubscriptionUsage(id: number) {
    return adminFetch<{ subscription: AdminSubscriptionRow['subscription'] }>(`/subscriptions/${id}/reset-usage`, {
      method: 'POST',
    });
  },
  revokeSubscriptionLink(id: number) {
    return adminFetch<{ subscription: AdminSubscriptionRow['subscription'] }>(`/subscriptions/${id}/reset-link`, {
      method: 'POST',
    });
  },
  resendSubscription(id: number) {
    return adminFetch<{ sent: boolean }>(`/subscriptions/${id}/resend`, {
      method: 'POST',
    });
  },
  rollbackSubscriptionRenewal(id: number) {
    return adminFetch<{ action: string; subscriptionId: number; note: string }>(
      `/subscriptions/${id}/rollback-renewal`,
      { method: 'POST' },
    );
  },
  getSanaeiSubDiagnostics(id: number) {
    return adminFetch<{ diagnostics: SanaeiClientDiagnostics }>(`/subscriptions/${id}/sanaei-details`);
  },
  clearSanaeiSubIps(id: number) {
    return adminFetch<{ ok: boolean }>(`/subscriptions/${id}/sanaei/clear-ips`, { method: 'POST' });
  },
  setSanaeiSubHwidBlocked(id: number, hwidId: string | number, blocked: boolean) {
    return adminFetch<{ ok: boolean }>(
      `/subscriptions/${id}/sanaei/hwids/${encodeURIComponent(String(hwidId))}/block`,
      {
        method: 'POST',
        body: JSON.stringify({ blocked }),
      },
    );
  },
  deleteSanaeiSubHwid(id: number, hwidId: string | number) {
    return adminFetch<{ ok: boolean }>(
      `/subscriptions/${id}/sanaei/hwids/${encodeURIComponent(String(hwidId))}`,
      { method: 'DELETE' },
    );
  },
  reviewReceipt(
    id: number,
    decision: 'approved' | 'rejected',
    rejectionReason?: string,
    approvedAmountToman?: number,
    opts?: { enforcementMode?: 'auto_revoke' | 'manual_only'; restrictUserInstant?: boolean },
  ) {
    return adminFetch<{
      outcome: string;
      underpaid?: boolean;
      provisionalUnderpaidShortfallToman?: number;
      provisioningOutcome?: string;
      enforcement?: EnforceRejectedResult;
      receipt?: AdminReceiptRow['receipt'];
    }>(`/receipts/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        rejectionReason,
        ...(approvedAmountToman !== undefined ? { approvedAmountToman } : {}),
        ...(opts?.enforcementMode ? { enforcementMode: opts.enforcementMode } : {}),
        ...(opts?.restrictUserInstant !== undefined ? { restrictUserInstant: opts.restrictUserInstant } : {}),
      }),
    });
  },
  retryReceiptArchive(id: number) {
    return adminFetch<{ attempted: number; archived: number; failed: number }>(
      `/receipts/${id}/retry-archive`,
      { method: 'POST' },
    );
  },
  retryFailedArchives() {
    return adminFetch<{ attempted: number; archived: number; failed: number }>(
      '/receipts/retry-failed-archives',
      { method: 'POST' },
    );
  },
  getCatalog() {
    return adminFetch<{ products: AdminProduct[]; panelPricing?: Record<string, PanelPricingSummary> }>('/catalog');
  },
  createProduct(body: Record<string, unknown>) {
    return adminFetch('/products', { method: 'POST', body: JSON.stringify(body) });
  },
  updateProduct(id: number, body: Record<string, unknown>) {
    return adminFetch(`/products/${id}`, { method: 'PUT', body: JSON.stringify(body) });
  },
  deleteProduct(id: number) {
    return adminFetch(`/products/${id}`, { method: 'DELETE' });
  },
  createVariant(body: {
    productId: number;
    name: string;
    trafficGb: number;
    durationDays: number;
    priceToman: number;
    costPriceToman?: number;
    inheritPrice?: boolean;
    inheritCost?: boolean;
    upstreamParams: Record<string, unknown>;
  }) {
    return adminFetch('/variants', { method: 'POST', body: JSON.stringify(body) });
  },
  updateVariant(id: number, body: Record<string, unknown>) {
    return adminFetch(`/variants/${id}`, { method: 'PUT', body: JSON.stringify(body) });
  },
  bulkMultiplyPrices(body: {
    scopeType: 'all' | 'provider' | 'product';
    providerKey?: string;
    productId?: number;
    multiplier: number;
    roundStepToman?: number;
    applyToVariants?: boolean;
    applyToCustomRates?: boolean;
    previewOnly?: boolean;
  }) {
    return adminFetch<{
      result: {
        previewOnly: boolean;
        multiplier: number;
        roundStepToman: number;
        variantChanges: Array<{
          id: number;
          productId: number;
          productName: string;
          name: string;
          beforePriceToman: number;
          afterPriceToman: number;
        }>;
        productRateChanges: Array<{
          id: number;
          name: string;
          beforePerGb: number;
          afterPerGb: number;
          beforePerDay: number;
          afterPerDay: number;
          beforeBase: number;
          afterBase: number;
        }>;
      };
    }>('/catalog/bulk-price', { method: 'POST', body: JSON.stringify(body) });
  },
  deleteVariant(id: number) {
    return adminFetch(`/variants/${id}`, { method: 'DELETE' });
  },
  quoteCatalog(body: { variantId?: number; productId?: number; days?: number; gb?: number }) {
    return adminFetch<{
      quote: {
        providerKey: string;
        productId: number;
        days: number;
        gb: number;
        amountToman: number;
      };
    }>('/catalog/quote', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getCards() {
    return adminFetch<{ cards: BankCardEntry[] }>('/cards');
  },
  createCard(body: {
    label: string;
    cardNumber: string;
    cardHolder: string;
    dailyCapToman: number;
    isActive: boolean;
    sortOrder?: number;
  }) {
    return adminFetch<{ card: BankCardEntry }>('/cards', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  updateCard(id: number, patch: Partial<BankCardEntry>) {
    return adminFetch<{ card: BankCardEntry }>(`/cards/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },
  deleteCard(id: number) {
    return adminFetch<{ deleted: boolean }>(`/cards/${id}`, { method: 'DELETE' });
  },
  searchUsers(
    q: string,
    filter:
      | 'all'
      | 'banned'
      | 'has_subs'
      | 'active_subs'
      | 'tg_admins'
      | 'bot_blocked'
      | 'has_pending_ticket'
      | 'zero_orders'
      | 'trial_no_purchase'
      | 'instant_blocked'
      | 'has_rejected_receipt' = 'all',
    extra: {
      minBalance?: string;
      minSpent?: string;
      providerKey?: string;
      sortBy?: 'createdAt' | 'walletBalance' | 'spent' | 'ordersCount';
      sortDir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (q.trim()) qs.set('q', q.trim());
    if (filter !== 'all') qs.set('filter', filter);
    if (extra.minBalance?.trim()) qs.set('minBalance', extra.minBalance.trim());
    if (extra.minSpent?.trim()) qs.set('minSpent', extra.minSpent.trim());
    if (extra.providerKey) qs.set('providerKey', extra.providerKey);
    if (extra.sortBy) qs.set('sortBy', extra.sortBy);
    if (extra.sortDir) qs.set('sortDir', extra.sortDir);
    if (extra.limit) qs.set('limit', String(extra.limit));
    if (extra.offset) qs.set('offset', String(extra.offset));
    return adminFetch<{
      users: AdminUserListItem[];
      totalMatched?: number;
      summary?: {
        totalUsers: number;
        activeSubUsers: number;
        payingUsers: number;
        bannedUsers: number;
        botBlockedUsers: number;
        totalWalletLiabilityToman: number;
      };
    }>(`/users?${qs.toString()}`);
  },
  bulkUsers(body: {
    userIds: number[];
    action: 'ban' | 'unban' | 'wallet_adjust' | 'dm';
    reason?: string;
    deltaToman?: number;
    messageText?: string;
  }) {
    return adminFetch<{
      total: number;
      succeeded: number;
      failed: number;
      errors: Array<{ userId: number; message: string }>;
    }>('/users/bulk', { method: 'POST', body: JSON.stringify(body) });
  },
  getUserDetail(id: number) {
    return adminFetch<{
      user: {
        id: number;
        username: string | null;
        firstName?: string | null;
        lastName?: string | null;
        walletBalance: number;
        isBanned: number;
        botBlockedAt?: number | null;
        instantDeliveryBlocked?: number;
        instantTrustNote?: string | null;
        adminNotes?: string | null;
        customCommissionPercent?: number | null;
        referralCode?: string | null;
        referredByUserId?: number | null;
        createdAt?: number;
      };
      hasActiveTrial: boolean;
      telegramAdminRecord?: TelegramAdminEntry | null;
      stats?: {
        completedPurchaseCount: number;
        totalSpentToman: number;
        averagePurchaseToman: number;
        approvedReceiptsCount?: number;
        rejectedReceiptsCount?: number;
        pendingInstantCount?: number;
        manualPendingCount?: number;
      };
      subscriptions: Array<{
        id: number;
        label: string;
        productName?: string;
        providerKey: string;
        upstreamId: string;
        subscriptionUrl?: string;
        status: string;
        usedBytes?: number;
        totalBytes?: number;
        expiresAtMs?: number | null;
        createdAtMs?: number;
        isTrial?: boolean;
        canDisable?: boolean;
        canResetUsage?: boolean;
        canRevoke?: boolean;
        canUpdateLimits?: boolean;
        isSanaei?: boolean;
      }>;
      orders?: Array<{
        id: number;
        orderType: string;
        paymentMethod?: string;
        providerKey: string;
        amountToman: number;
        status: string;
        isProvisional?: number;
        canRollbackRenewal?: boolean;
        desiredUsername?: string | null;
        lastError?: string | null;
        cardNumberSnapshot: string | null;
        createdAt: number;
      }>;
      receipts?: Array<{
        id: number;
        orderId?: number | null;
        purpose: string;
        amountToman: number;
        approvedAmountToman: number | null;
        status: 'pending' | 'approved' | 'rejected';
        instantProvisioned?: number;
        provisionalWalletCreditToman?: number;
        enforcementStatus?: string;
        enforcementSummaryJson?: string | null;
        rejectionReason?: string | null;
        cardNumberSnapshot: string | null;
        imagePath: string | null;
        createdAt: number;
      }>;
      transactions: Array<{ id: number; type: string; amountToman: number; balanceAfter?: number; note: string | null; createdAt?: number }>;
      messages?: AdminUserMessageRow[];
      messagesTotal?: number;
    }>(`/users/${id}`);
  },
  updateUserInstantTrust(id: number, blocked: boolean, note?: string | null) {
    return adminFetch<{ user: { id: number; instantDeliveryBlocked: number; instantTrustNote: string | null } }>(
      `/users/${id}/instant-trust`,
      {
        method: 'PATCH',
        body: JSON.stringify({ blocked, note: note ?? null }),
      },
    );
  },
  getUserMessages(id: number, limit = 50, offset = 0) {
    return adminFetch<{ messages: AdminUserMessageRow[]; total: number }>(
      `/users/${id}/messages?limit=${limit}&offset=${offset}`,
    );
  },
  banUser(id: number, isBanned: boolean) {
    return adminFetch(`/users/${id}/ban`, {
      method: 'POST',
      body: JSON.stringify({ isBanned }),
    });
  },
  adjustWallet(id: number, deltaToman: number, reason?: string) {
    return adminFetch(`/users/${id}/wallet`, {
      method: 'POST',
      body: JSON.stringify({
        deltaToman,
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      }),
    });
  },
  resetTrial(id: number) {
    return adminFetch(`/users/${id}/reset-trial`, { method: 'POST' });
  },
  giftUserSubscription(
    id: number,
    body: {
      productId: number;
      trafficGb: number;
      durationDays: number;
      desiredUsername?: string;
      note?: string;
      notifyUser?: boolean;
    },
  ) {
    return adminFetch<{ order: { id: number }; subscription: { id: number; upstreamId: string; subscriptionUrl: string } }>(
      `/users/${id}/gift-subscription`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  messageUser(id: number, text: string) {
    return adminFetch<{ ok: boolean }>(`/users/${id}/message`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  },
  updateUserNotes(id: number, adminNotes: string | null) {
    return adminFetch(`/users/${id}/notes`, {
      method: 'PATCH',
      body: JSON.stringify({ adminNotes }),
    });
  },
  updateUserCommission(id: number, customCommissionPercent: number | null) {
    return adminFetch(`/users/${id}/commission`, {
      method: 'PATCH',
      body: JSON.stringify({ customCommissionPercent }),
    });
  },
  getSettings() {
    return adminFetch<{ settings: Record<string, unknown> }>('/settings');
  },
  updateSettings(patch: Record<string, unknown>) {
    return adminFetch<{ settings: Record<string, unknown> }>('/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },
  verifyChannel(kind: 'archive' | 'alerts' | 'forced_join', chatId: string) {
    return adminFetch<{ ok: boolean; channel: ChannelState; message: string }>(
      `/settings/channels/${kind}/verify`,
      {
        method: 'POST',
        body: JSON.stringify({ chatId }),
      },
    );
  },
  getPromos() {
    return adminFetch<{ promos: AdminPromoCode[] }>('/promos');
  },
  createPromo(body: {
    code: string;
    discountType: 'percent' | 'fixed_toman';
    discountValue: number;
    maxDiscountToman?: number;
    minOrderToman?: number;
    maxTotalUses?: number;
    maxUsesPerUser?: number;
    appliesToProductId?: number | null;
    appliesToFlow?: 'all' | 'new' | 'renewal';
    firstOrderOnly?: boolean;
    restrictedUserIds?: number[];
    requiredReferrerUserId?: number | null;
    startsAt?: number | null;
    expiresAt?: number | null;
    note?: string | null;
  }) {
    return adminFetch<{ promo: AdminPromoCode }>('/promos', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  updatePromo(id: number, patch: Record<string, unknown>) {
    return adminFetch<{ promo: AdminPromoCode }>(`/promos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  togglePromo(id: number, isActive: boolean) {
    return adminFetch<{ promo: AdminPromoCode }>(`/promos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
  },
  deletePromo(id: number) {
    return adminFetch<{ deleted: boolean }>(`/promos/${id}`, { method: 'DELETE' });
  },
  getCampaigns() {
    return adminFetch<{
      campaigns: AdminCampaign[];
      targetCounts: {
        all: number;
        active_subs: number;
        no_orders: number;
        trial_no_purchase?: number;
        has_wallet_balance?: number;
        expiring_soon_3d?: number;
        expired_subs?: number;
      };
    }>('/campaigns');
  },
  launchCampaign(body: {
    title: string;
    messageText: string;
    audience: CampaignAudienceType;
    ctaType: 'none' | 'shop' | 'url';
    ctaLabel?: string;
    ctaUrl?: string;
  }) {
    return adminFetch<{ campaign: AdminCampaign }>('/campaigns', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getTelegramStatus() {
    return adminFetch<{
      botUsername: string | null;
      botId: number | null;
      webhookUrl: string;
      pendingUpdateCount: number;
      lastErrorDate: number | null;
      lastErrorMessage: string | null;
      maxConnections: number | null;
      ipAddress: string | null;
    }>('/telegram/status');
  },
  sendTestTelegramAlert() {
    return adminFetch<{ deliveredChats: number; alertsChannelDelivered: boolean }>('/telegram/test-alert', {
      method: 'POST',
    });
  },
  getBanners() {
    return adminFetch<{
      banners: Array<{
        id: string;
        label: string;
        description: string;
        available: boolean;
        sizeBytes: number;
        updatedAt: number;
        defaultCaption: string;
        defaultButtonLabel: string;
        effectiveCaption: string;
        effectiveButtonLabel: string;
      }>;
      hasCustom: boolean;
      customMeta: { exists: boolean; sizeBytes: number; updatedAt: number; contentType: string } | null;
      config: PromoBannersConfig;
      recipientIds: number[];
      recipientCount: number;
      botUsername: string | null;
    }>('/banners');
  },
  uploadCustomBanner(file: File) {
    const fd = new FormData();
    fd.append('file', file);
    return adminFetch<{ ok: boolean; sizeBytes: number; contentType: string }>('/banners/custom', {
      method: 'POST',
      body: fd,
    });
  },
  deleteCustomBanner() {
    return adminFetch<{ ok: boolean; removed: boolean }>('/banners/custom', {
      method: 'DELETE',
    });
  },
  sendBanners(body: {
    bannerId?: string;
    sendAll?: boolean;
    caption?: string;
    buttonLabel?: string;
    chatId?: number;
  }) {
    return adminFetch<{
      recipients: number[];
      sentCount: number;
      failedCount: number;
      results: Array<{ bannerId: string; chatId: number; ok: boolean; messageId?: number; error?: string }>;
    }>('/banners/send', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  registerTelegramWebhook() {
    return adminFetch<{ ok: boolean; skipped?: boolean; webhookUrl?: string; detail: string }>(
      '/telegram/register-webhook',
      { method: 'POST' },
    );
  },
  getSystemUpdates(refresh = false) {
    return adminFetch<{ updates: SystemUpdateStatus }>(`/system/updates${refresh ? '?refresh=1' : ''}`);
  },
  triggerSystemUpdate() {
    return adminFetch<{
      started: boolean;
      mode: 'systemd_path' | 'manual_cli';
      manualCommand: string;
      message: string;
    }>('/system/updates/apply', { method: 'POST' });
  },
};

export interface AdminPromoCode {
  id: number;
  code: string;
  discountType: 'percent' | 'fixed_toman';
  discountValue: number;
  maxDiscountToman: number;
  minOrderToman: number;
  maxTotalUses: number;
  usedCount: number;
  maxUsesPerUser: number;
  appliesToProductId: number | null;
  appliesToFlow?: 'all' | 'new' | 'renewal';
  firstOrderOnly?: boolean;
  restrictedUserId?: number | null;
  restrictedUserIds?: number[];
  requiredReferrerUserId?: number | null;
  startsAt?: number | null;
  expiresAt: number | null;
  note?: string | null;
  isActive: boolean;
  totalDiscountGrantedToman: number;
  createdAt: number;
}

export type CampaignAudienceType =
  | 'all'
  | 'active_subs'
  | 'no_orders'
  | 'trial_no_purchase'
  | 'has_wallet_balance'
  | 'expiring_soon_3d'
  | 'expired_subs';

export interface AdminCampaign {
  id: number;
  title: string;
  messageText: string;
  audience: CampaignAudienceType;
  ctaLabel: string | null;
  ctaType: 'none' | 'shop' | 'url';
  ctaUrl: string | null;
  status: 'sending' | 'completed' | 'failed';
  totalTargets: number;
  sentCount: number;
  failedCount: number;
  createdAt: number;
  completedAt: number | null;
}
