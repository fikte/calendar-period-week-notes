// src/views/PeriodMonthView.js
import {
    ItemView,
    debounce,
    TFile,
    TFolder,
    Menu,
    Notice,
    MarkdownRenderer,
    setIcon,
    requestUrl,
    Platform
} from 'obsidian';

// External libraries
import ICAL from 'ical.js';
import moment from 'moment';

// Constants
import { VIEW_TYPE_PERIOD, DASHBOARDWIDGETS, PINNED_HIGHLIGHT_COLORS } from '../data/constants.js';

// Utilities
import {
    getPeriodWeek,
    isSameDay,
    formatDate,
    formatMonthTitle
} from '../utils/dateUtils.js';

import {
    blendRgbaColors,
    parseRgbaString
} from '../utils/colorUtils.js';

// Widgets
import { CssChartRenderer } from '../widgets/CssChartRenderer.js';

// Modals
import { ActionChoiceModal } from '../modals/ActionChoiceModal.js';
import { ConfirmationModal } from '../modals/ConfirmationModal.js';
import { TodoistTaskModal } from '../modals/TodoistTaskModal.js';
import { FilterSuggest, TagSuggest } from '../utils/suggesters.js';
import { GoalDataAggregator } from '../widgets/GoalDataAggregator';
import { GoalTracker } from "../logic/GoalTracker.js";
//import { TASK_LAYOUTS } from '../data/taskLayouts.js';
import { TaskLayoutRenderer } from '../services/TaskLayoutRenderer';
import { TaskProviderService } from '../services/TaskProviderService.js';

export { VIEW_TYPE_PERIOD };

/**
 * The main view class for the plugin, handling all rendering and user interaction.
 */
export class PeriodMonthView extends ItemView {

    constructor(leaf, plugin) {
        super(leaf);
        this.activePopupArgs = null;
        this.isTogglingTask = false;
        this.activeHoverCell = null;
        this.plugin = plugin;
        this.calendarHeaderRowEl = null;
        this.pinnedSortOrder = this.plugin.settings.pinnedNotesSortOrder;
        this.blurActiveInput = this.blurActiveInput.bind(this);
        this.dashboardContentEl = null;
        this.dashboardTaskDebounceTimer = null;
        this.dashboardCreationDebounceTimer = null;
        this.dashboardRefreshTimers = new Map();
        this.todoistModalCloseObserver = null;
        this.todoistModalRefreshTimeout = null;
        this.todoistExternalRefreshTimer = null;
        this.todoistTaskAutoRefreshInterval = null;
        this.fileToHeatmapCache = new Map();
        this.statusBarObserver = null;
        this.heatmapRefreshDebounceTimer = null;
        this.lastTasksDashboardState = ''; // Used to detect changes in tasks for heatmap refreshes.
        this.lastTaskLines = new Map(); // Caches last known task lines per file for change detection.

        this.mobileBlurTimeout = null;
        this.activeEditingTimeout = null;
        this.isActivelyEditing = false;
        this.scratchpadActionsContainer = null;

        // --- State Management ---
        this.displayedMonth = new Date(); // The month currently shown in the calendar.
        this.isVerticalView = false;      // Toggles between single-month and vertical scroll view.
        this.isPopupLocked = false;       // Tracks if popups are globally disabled
        this.isCalendarCollapsed = false; // Toggles the visibility of the calendar grid.
        this.calendarWasCollapsedForEditing = false;
        this.isCollapseTogglePressed = false;
        this.isScratchpadPreview = false; // Toggles scratchpad between edit and preview mode.
        this.activeTab = null;            // Tracks the currently selected tab ('scratch', 'notes', etc.).
        this.isProgrammaticScroll = false; // Prevents scroll event loops during programmatic scrolling.
        this.isDraggingNote = false;      // Tracks if a note is currently being dragged for reordering.
        this.isMouseDown = false;         // Tracks if the mouse button is currently pressed.
        this.isReorderModeActive = false;
        this.dashboardViewMode = this.plugin.settings.defaultDashboardView || 'creation';
        this.taskBarChartMode = this.plugin.settings.taskBarChartDefaultMode;

        // --- Search and Data States ---
        this.notesViewMode = this.plugin.settings.notesViewMode;
        this.dashboardSearchTerm = "";
        this.notesSearchTerm = "";
        this.tasksSearchTerm = "";
        this.scratchpadSearchTerm = "";
        this.assetsSearchTerm = "";
        this.collapsedNoteGroups = this.plugin.settings.collapsedNoteGroups || {};
        this.collapsedTaskGroups = this.plugin.settings.collapsedTaskGroups || {};
        this.collapsedAssetGroups = this.plugin.settings.collapsedAssetGroups || {};

        // --- Caching and Data Maps ---
        // These maps store pre-processed data to avoid re-scanning the vault on every render.
        this.noteText = "";
        this.allTasks = [];
        this.taskProvider = new TaskProviderService(this.app, this.plugin);
        this.createdNotesMap = new Map();
        this.modifiedNotesMap = new Map();
        this.assetCreationMap = new Map();
        this.allCreatedNotesMap = new Map();
        this.tasksByDate = new Map();
        this.icsEventsByDate = new Map();
        this.processedEventSignatures = new Set();
        this.taskCache = new Map(); // Caches task content of files to detect changes.
        this.fileToTaskDates = new Map(); // Tracks which dates a file has tasks for. <filePath, Set<dateKey>>
        this.isAssetsGridView = this.plugin.settings.assetsDefaultView === 'grid';
        this.unusedAssetPathsCache = new Set();
        this.isUnusedAssetCacheValid = false;

        // --- UI and Event Handling ---
        this.todayBtn = null;
        this.scratchWrapperEl = null;
        this.scratchpadViewToggleBtn = null;
        this.hoverTimeout = null;
        this.hideTimeout = null;
        this.popupEl = null;
        this.taskRefreshDebounceTimer = null;
        this.titleUpdateTimeout = null;
        this.existingWeeklyNotes = new Set();
        this.dailyRefreshTimeout = null;
        this.themeObserver = null;
        this.lastKnownToday = new Date();
        this.scratchpadFrontmatter = '';
        this.scratchpadRevision = 0;
        this.pendingScratchpadSave = null;
        this.scratchpadWrite = null;

        this.isAlertSnoozed = false;
        this.snoozedAlertsTimestamp = null;

        // --- Mobile Keyboard Handling ---
        this.isEditingMobile = false;

        this.layoutRenderer = new TaskLayoutRenderer(this.app, this, this.plugin);

        // Initialize a MutationObserver to watch for theme changes.
        this.themeObserver = new MutationObserver(() => {
            // Debounce the re-render to avoid multiple calls during theme switching.
            if (this.themeChangeDebounceTimer) {
                window.clearTimeout(this.themeChangeDebounceTimer);
            }
            this.themeChangeDebounceTimer = window.setTimeout(() => {
                // If the calendar grid exists, re-render it to apply new theme colors.
                if (this.calendarBodyEl) {
                    this.renderCalendar();
                }
            }, 100); // A 100ms delay is usually sufficient.
        });

        // Start observing the `class` attribute on the document body.
        this.themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class']
        });

        this.registerDomEvent(document, 'mouseup', () => {
            if (this.isMouseDown) {
                this.isMouseDown = false;
            }
            if (this.isDraggingNote) {
                this.isDraggingNote = false;
            }
        });

        const debouncedResize = debounce(() => {
            if (this.monthNameEl) this.updateMonthTitle();
            this.updateAlertHeader();
        }, 100, true);

        this.registerDomEvent(window, 'resize', () => {
            debouncedResize();
        });

        this.debouncedCalendarRefresh = debounce(() => {
            if (this.isVerticalView) {
                this.render();
            } else {
                this.renderCalendar();
            }
        }, 300, true);

        this.debouncedDashboardRefresh = debounce(() => {
            this.populateDashboard();
        }, 300, true);

        this.debouncedPopulateNotes = debounce(() => this.populateNotes(), 250, true);

        this.debouncedPopulateTasks = debounce(() => this.populateTasks(), 250, true);

        this.debouncedRebuildDashboards = debounce(async (file) => {
            if (!this.dashboardContentEl) return;

            if (this.dashboardViewMode === 'tasks') {
                this.lastTasksState = '';
                this.lastCreationState = '';
                await this.populateDashboard(true);
            } else if (this.dashboardViewMode === 'creation') {
                let widgetGrid = this.dashboardContentEl.querySelector('.cpwn-pm-dashboard-grid');

                if (!widgetGrid) {
                    this.dashboardContentEl.empty();
                    widgetGrid = this.dashboardContentEl.createDiv({ cls: 'cpwn-pm-dashboard-grid' });
                }

                await this.populateCreationDashboard(widgetGrid, file);
            }
        }, 150, true);


        this.registerEvent(
            this.app.workspace.on('cpwn-pm-dashboard-refresh', () => {
                if (this.dashboardContentEl) {
                    this.populateDashboard();
                }
            })
        );
    }

    async buildHeatmapFileCache() {
        this.fileToHeatmapCache.clear();
        const allFiles = this.app.vault.getFiles();

        allFiles.forEach(file => {
            const matchingHeatmaps = new Set();
            this.plugin.settings.customHeatmaps.forEach((config, index) => {
                if (this._matchesHeatmapRule(file, config)) {
                    matchingHeatmaps.add(index);
                }
            });

            if (matchingHeatmaps.size > 0) {
                this.fileToHeatmapCache.set(file.path, matchingHeatmaps);
            }
        });
    }

    async hasUnlinkedAssets() {
        if (!this.plugin.settings.showUnusedAssetsIndicator) {
            return false;
        }
        if (!this.isUnusedAssetCacheValid) {
            this.unusedAssetPathsCache = await this.getUnusedAssetPaths();
            this.isUnusedAssetCacheValid = true;
        }
        return this.unusedAssetPathsCache && this.unusedAssetPathsCache.size > 0;
    }

    handleKeyDown(event) {
        // Check if the pressed key is 'Escape' and if the vertical view is active.
        if (event.key === 'Escape' && this.isVerticalView) {
            // Prevent the default 'Escape' key behavior (like closing modals).
            event.preventDefault();

            // Set the state back to the main calendar grid view.
            this.isVerticalView = false;

            // Re-render the view to display the grid.
            this.render();
        }
    }

    blurActiveInput() {
        window.setTimeout(() => {
            const activeEl = document.activeElement;

            // Check if it's an element that can be blurred before calling the method
            if (activeEl instanceof HTMLElement && typeof activeEl.blur === 'function') {
                activeEl.blur();
            }
        }, 0);
    }

    renderPriorityIcon(containerEl, priority) {
        const priorityStr = String(priority || '2'); // Default to '2' (Medium/Normal)

        const priorityConfig = {
            '0': { icon: 'chevrons-up', label: 'Highest Priority' },
            '1': { icon: 'chevron-up', label: 'High Priority' },
            '2': { icon: 'minus', label: 'Medium Priority' },
            '3': { icon: '', label: 'Normal Priority' }, // Sometimes 3 is Normal in other plugins
            '4': { icon: 'chevron-down', label: 'Low Priority' },
            '5': { icon: 'chevrons-down', label: 'Lowest Priority' }
        };

        // Normalize key
        const priorityKey = {
            'highest': '0', 'high': '1', 'medium': '2', 'normal': '2',
            'low': '4', 'lowest': '5', 'none': '5'
        }[priorityStr.toLowerCase()] || priorityStr;

        const config = priorityConfig[priorityKey];

        if (config && config.icon) {
            // Set tooltip ON THE CONTAINER
            containerEl.setAttribute('aria-label', config.label);

            // Render the icon inside it
            setIcon(containerEl, config.icon);

            // Add classes to the SVG for styling
            const svg = containerEl.querySelector('svg');
            if (svg) {
                svg.classList.add('cpwn-priority-icon');
                svg.dataset.priority = priorityKey;
            }
        }
    }

    /**
     * The single source of truth for collapsing or expanding the calendar view.
     * @param {boolean} shouldBeCollapsed - The desired state. True to collapse, false to expand.
     */
    toggleCalendar(shouldBeCollapsed) {
        // If the UI is already in the desired state, do nothing.
        if (this.isCalendarCollapsed === shouldBeCollapsed) {
            return;
        }

        this.isCalendarCollapsed = shouldBeCollapsed;

        // Toggle the main CSS class that controls the collapse animation.
        // The CSS will automatically handle rotating the chevron icon.
        if (this.containerEl && this.containerEl.firstElementChild) {
            this.containerEl.firstElementChild.classList.toggle('cpwn-calendar-collapsed', shouldBeCollapsed);
        }
    }

    async refreshWithNewSettings(newSettings) {
        this.plugin.settings = newSettings;
        await this.populateNotes();
    }

    updateDynamicPadding() {
        if (Platform.isMobile) return; // Don't run this logic on mobile

        const statusBar = document.querySelector('.status-bar');
        const contentWrapper = this.containerEl.querySelector('.cpwn-tabs-content-wrapper');

        if (statusBar && contentWrapper) {
            const statusBarHeight = statusBar.offsetHeight;
            contentWrapper.classList.add('cpwn-container-with-statusbar');
            contentWrapper.style.setProperty('--status-bar-height', `${statusBarHeight}px`);

        }
    }

    /**
     * Checks all incomplete tasks for alerts that are Due or Past Due.
     * Returns an array of alerting tasks.
     */
    getAlertingTasks() {
        const now = moment();
        const alertingTasks = [];


        this.allTasks.forEach(task => {
            if (task.status.type === 'DONE') return;

            const parsed = this.parseAndStripAlerts(task.description, task.dueDate);
            if (parsed.alert) {

                const alertMoment = moment(`${parsed.alert.date} ${parsed.alert.time}`, 'YYYY-MM-DD HH:mm');
                if (alertMoment.isValid()) {

                    // LOGIC: Is the alert time passed? (Overdue)
                    if (alertMoment.isBefore(now)) {
                        alertingTasks.push({
                            task: task,
                            time: alertMoment,
                            text: parsed.text
                        });
                    }
                }
            }
        });

        // Sort by most overdue first
        return alertingTasks.sort((a, b) => a.time.diff(b.time));
    }


    renderTaskSummaryWidget(parent, title, incompleteTasks, completedTasks, overdueTasks = [], inProgressTasks = [], noDueTasks = [], widgetKey, existingElement = null) {

        let widgetContainer;

        if (existingElement) {
            // UPDATE MODE: Reuse existing container
            widgetContainer = existingElement;
            widgetContainer.empty(); // Clear old header/bars
            // Reset classes to ensure clean state
            widgetContainer.className = 'cpwn-pm-widget-container cpwn-pm-widget-small is-summary-widget';
        } else {
            // CREATE MODE: Create new container in parent
            widgetContainer = parent.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-small is-summary-widget' });
        }

        // Ensure ID is set
        widgetContainer.id = `cpwn-widget-${widgetKey}`;

        let { title: titleNew, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, title);

        // --- State Management ---
        const states = ['full', 'mini'];
        let currentState = this.plugin.settings.smallWidgetStates[widgetKey] || 'full';

        // --- UI Elements ---
        const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });

        let toggleIcon = '';

        if (showChevron) {
            toggleIcon = header.createDiv({ cls: 'cpwn-summary-toggle-icon' });
        }
        if (showTitle) {
            const titleEl = header.createEl('h3', { text: titleNew });
        }

        // --- Core Rendering Logic ---
        const totalTasks = (incompleteTasks?.length || 0) + (completedTasks?.length || 0) + (overdueTasks?.length || 0) + (inProgressTasks?.length || 0) + (noDueTasks?.length || 0);
        const isEmpty = totalTasks === 0;

        // --- UI Update and Click Handlers ---
        const updateView = () => {
            widgetContainer.removeClasses(['cpwn-is-full', 'cpwn-is-mini']);
            widgetContainer.addClass(`cpwn-is-${currentState}`);

            if (showChevron) {
                setIcon(toggleIcon, 'chevron-down');
            }
            if (isEmpty && currentState === 'full') {
                widgetContainer.addClass('cpwn-widget-empty-full');
            } else {
                widgetContainer.removeClass('cpwn-widget-empty-full');
            }
        };

        if (isEmpty) {
            widgetContainer.createDiv({ text: 'No tasks in this period.', cls: 'cpwn-task-group-empty-message' });
        } else {
            const barAndLegendWrapper = widgetContainer.createDiv({ cls: 'bar-and-cpwn-legend-wrapper' });
            const progressBar = barAndLegendWrapper.createDiv({ cls: 'cpwn-pm-progress-bar' });
            const legend = barAndLegendWrapper.createDiv({ cls: 'cpwn-pm-progress-legend' });

            // --- setupSegment function ---
            const setupSegment = (tasks, type) => {
                if (!tasks || tasks.length === 0) return;

                const segment = progressBar.createDiv({
                    cls: `cpwn-pm-progress-segment ${type}`,
                    text: tasks.length,
                });
                segment.classList.add('cpwn-pm-progress-segment');
                segment.style.setProperty('--cpwn-segment-width', `${(tasks.length / totalTasks) * 100}%`);
                segment.addClass('is-interactive');

                let bgColor = '';
                switch (type) {
                    case 'overdue':
                        bgColor = this.plugin.settings.taskStatusColorOverdue;
                        break;
                    case 'in-progress':
                        bgColor = this.plugin.settings.taskStatusColorInProgress;
                        break;
                    case 'incomplete':
                        bgColor = this.plugin.settings.taskStatusColorOpen;
                        break;
                    case 'completed':
                        bgColor = this.plugin.settings.taskStatusColorCompleted;
                        break;
                    case 'no-due':
                        bgColor = 'rgba(158, 158, 158, 0.5)';
                        break;
                }
                if (bgColor) {
                    segment.style.backgroundColor = bgColor;
                }

                segment.addEventListener('mouseenter', () => {
                    if (this.isPopupLocked) return;
                    window.clearTimeout(this.hideTimeout);
                    this.hideFilePopup();

                    const isCompleted = type === 'completed';
                    const isOverdue = type === 'overdue';
                    const isInProgress = type === 'in-progress';
                    const isNoDue = type === 'no-due';

                    let popupTitleText = 'To do';
                    if (isCompleted) {
                        popupTitleText = 'Done';
                    } else if (isOverdue) {
                        popupTitleText = 'Overdue';
                    } else if (isInProgress) {
                        popupTitleText = 'In progress';
                    } else if (isNoDue) {
                        popupTitleText = 'No due date';
                    } else if (widgetKey === 'futureNoDue' && type === 'incomplete') {
                        popupTitleText = 'Future';
                    }

                    const popupTitle = `${title} - ${popupTitleText}`;
                    this.hoverTimeout = window.setTimeout(() => {
                        this.showFilePopup(segment, { tasks: tasks }, popupTitle);
                    }, this.plugin.settings.otherNoteHoverDelay);
                });

                segment.addEventListener('mouseleave', () => {
                    window.clearTimeout(this.hoverTimeout);
                    this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), this.plugin.settings.popupHideDelay);
                });

                let legendText = 'To do';
                if (widgetKey === 'futureNoDue' && type === 'incomplete') {
                    legendText = 'Future';
                } else if (type === 'completed') {
                    legendText = 'Done';
                } else if (type === 'overdue') {
                    legendText = 'Overdue';
                } else if (type === 'in-progress') {
                    legendText = 'In progress';
                } else if (type === 'no-due') {
                    legendText = 'No due date';
                }

                const legendItem = legend.createDiv({ cls: 'cpwn-legend-item' });
                // This sets the legend box color via CSS, but the new logic above sets the bar color
                const legendColorBox = legendItem.createDiv({ cls: `cpwn-legend-color-box ${type}` });
                if (bgColor) {
                    legendColorBox.style.backgroundColor = bgColor;
                }
                legendItem.createSpan({ text: legendText });
            };

            // Render segments in the correct visual order (MODIFIED)
            setupSegment(overdueTasks, 'overdue');
            setupSegment(incompleteTasks, 'incomplete');
            setupSegment(inProgressTasks, 'in-progress');
            setupSegment(noDueTasks, 'no-due');
            setupSegment(completedTasks, 'completed');
        }

        header.addEventListener('click', async (e) => {
            e.stopPropagation();
            e.stopImmediatePropagation();

            currentState = currentState === 'full' ? 'mini' : 'full';
            this.plugin.settings.smallWidgetStates[widgetKey] = currentState;
            await this.plugin.saveSettings();

            // Update the UI 
            widgetContainer.removeClass('cpwn-is-full', 'cpwn-is-mini');
            widgetContainer.addClass(`cpwn-is-${currentState}`);
            if (showChevron) {
                setIcon(toggleIcon, 'chevron-down');

            }
            // Handle the empty state styling
            if (isEmpty && currentState === 'full') {
                widgetContainer.addClass('cpwn-widget-empty-full');
            } else {
                widgetContainer.removeClass('cpwn-widget-empty-full');
            }
        });

        updateView();
    }

    getComputedCssVar(varName) {
        return getComputedStyle(this.containerEl).getPropertyValue(varName).trim();
    }

    /**
     * Renders a single, generalized heatmap widget for the dashboard.
     * @param {HTMLElement} parentContainer The parent element to append this widget to.
     * @param {string} title The title to display for the widget.
     * @param {Map<string, TFile[]>} dataMap A map where keys are 'YYYY-MM-DD' strings and values are arrays of files.
     * @param {string | string[]} colorSource The color(s) to use. Can be a single color string or an array of 4 color strings for a gradient.
     */
    async populateSingleHeatmapWidget(widgetContainer, title, dataMap, colorSource, options = {}, widgetKey) {

        if (!widgetKey) {
            console.error("Heatmap widget rendered without a widgetKey:", title);
            return;
        }

        if (widgetKey.startsWith('custom-')) {
            const index = parseInt(widgetKey.split('-')[1], 10);
            const savedConfig = this.plugin.settings.customHeatmaps[index];
            if (savedConfig) {
                // Merge saved config into options, preserving existing date calculations
                options = { ...savedConfig, ...options };
            }
        }

        // --- 1. LIVE DATA STORAGE ---
        // We store the latest data in a class-level map. 
        // This allows existing event listeners to always access the "freshest" data 
        // without needing to be removed and re-added.
        if (!this.liveHeatmapData) this.liveHeatmapData = new Map();
        this.liveHeatmapData.set(widgetKey, {
            mainMap: dataMap,
            colorSource: colorSource,
            options: options
        });

        // --- 2. SMART UPDATE CHECK ---
        // If the grid already exists, we skip the expensive DOM building
        // and just refresh the colors and numbers.
        const existingGrid = widgetContainer.querySelector('.cpwn-heatmap-grid');
        if (existingGrid) {
            this.refreshHeatmapVisuals(widgetContainer, widgetKey, options.modifiedFile);
            return;
        }

        let { title: titleNew, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, title);

        widgetContainer.empty();

        const isCollapsed = this.plugin.settings.collapsedHeatmaps[widgetKey] === true;
        if (isCollapsed) {
            widgetContainer.addClass('cpwn-is-collapsed');
        }

        const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });

        // 1. Collapse Icon
        let collapseIcon = '';
        if (showChevron) {
            collapseIcon = header.createDiv({ cls: 'cpwn-heatmap-collapse-icon' });
            setIcon(collapseIcon, 'chevron-down');
        }

        let titleEl = '';
        // 2. Clickable Title
        if (showTitle) {
            titleEl = header.createEl('h3', { text: titleNew });

            // 3. Total Count
            const totalCountEl = header.createDiv({
                cls: 'cpwn-heatmap-total-count',
                text: "..." // Will be populated by refreshHeatmapVisuals immediately
            });

            let linkPath = '';
            if (widgetKey.startsWith('custom-')) {
                const index = parseInt(widgetKey.split('-')[1], 10);
                if (!isNaN(index)) {
                    linkPath = this.plugin.settings.customHeatmaps[index]?.linkPath;
                }
            } else if (widgetKey === 'tagHeatmap') {
                // NEW: Check tagHeatmapConfig for link
                linkPath = this.plugin.settings.tagHeatmapConfig?.linkPath;
            } else {
                linkPath = this.plugin.settings.heatmapLinkConfig[widgetKey];
            }

            if (linkPath) {
                totalCountEl.addClass('is-clickable');
                totalCountEl.setAttribute('aria-label', `Open note: ${linkPath}`);
                totalCountEl.addEventListener('click', async (event) => {
                    event.stopPropagation();
                    const file = this.app.vault.getAbstractFileByPath(linkPath);
                    if (file && file instanceof TFile) {
                        const openInNew = this.plugin.settings.heatmapTotalClickOpenAction === 'new-tab';
                        const leaf = this.app.workspace.getLeaf(event.shiftKey || openInNew);
                        await leaf.openFile(file);
                    } else {
                        new Notice(`Note not found: ${linkPath}`);
                    }
                });
            }
        }

        const heatmapContainer = widgetContainer.createDiv({ cls: 'cpwn-heatmap-container' });

        // Toggle collapse state
        if (showChevron) {
            collapseIcon.addEventListener('click', async () => {
                const currentlyCollapsed = widgetContainer.classList.toggle('cpwn-is-collapsed');
                this.plugin.settings.collapsedHeatmaps[widgetKey] = currentlyCollapsed;
                await this.plugin.saveSettings();
                if (!currentlyCollapsed) {
                    window.setTimeout(() => {
                        const todayCell = heatmapContainer.querySelector('.cpwn-heatmap-today-cell');
                        if (todayCell) {
                            const scrollPos = todayCell.offsetLeft - (heatmapContainer.offsetWidth / 2) + (todayCell.offsetWidth / 2);
                            heatmapContainer.scrollLeft = scrollPos;
                        }
                    }, 50);
                }
            });
        }

        if (showTitle) {
            titleEl.addEventListener('click', () => {
                const todayCell = heatmapContainer.querySelector('.cpwn-heatmap-today-cell');
                /*if (todayCell) {
                    const scrollPos = todayCell.offsetLeft - (heatmapContainer.offsetWidth / 2) + (todayCell.offsetWidth / 2);
                    heatmapContainer.scrollLeft = scrollPos;
                }*/
                if (todayCell) {
                    // Calculate max possible scroll (rightmost edge)
                    const maxScrollLeft = heatmapContainer.scrollWidth - heatmapContainer.clientWidth;

                    // Calculate where 'today' is physically located in the big grid
                    const todayLeft = todayCell.offsetLeft;

                    // We want 'today' to be, say, 100px from the right edge of the VISIBLE container
                    // Formula: ScrollPos = (Today's Position) - (Container Width) + (Desired Padding from Right)
                    // Let's say we want 2 weeks (~40px) padding from the right:
                    let targetScroll = todayLeft - heatmapContainer.clientWidth + 45;

                    // Clamp it: Can't scroll past the actual end (maxScrollLeft)
                    // But also ensure we don't underscroll if there's plenty of future space
                    if (targetScroll > maxScrollLeft) targetScroll = maxScrollLeft;
                    if (targetScroll < 0) targetScroll = 0;

                    // CHANGE: Use scrollTo with smooth behavior
                    heatmapContainer.scrollTo({
                        left: targetScroll,
                        behavior: 'smooth'
                    });
                }
            });
        }

        const dayLabelsContainer = heatmapContainer.createDiv({ cls: 'cpwn-heatmap-day-labels' });
        const grid = heatmapContainer.createDiv({ cls: 'cpwn-heatmap-grid' });
        let currentHoveredCell = null;
        const today = moment();
        const weekStartsOnMonday = this.plugin.settings.weekStartDay === 'monday';

        const dayLabels = weekStartsOnMonday ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        const todayDayIndex = weekStartsOnMonday ? (today.day() + 6) % 7 : today.day();

        dayLabels.forEach((day, index) => {
            const label = dayLabelsContainer.createSpan({ text: day });
            if (index === todayDayIndex) {
                label.addClass('cpwn-heatmap-today-label');
            }
        });

        const endDate = options.endDate || today.clone().endOf('month');
        const startDate = options.startDate || today.clone().subtract(11, 'months').startOf('month');
        const startDayOfWeek = startDate.day();
        const weekStartOffset = weekStartsOnMonday ? (startDayOfWeek === 0 ? -6 : 1 - startDayOfWeek) : -startDayOfWeek;

        startDate.add(weekStartOffset, 'days');

        let currentDay = startDate.clone();
        let colIndex = 1;
        const seenMonths = new Set();

        while (currentDay.isSameOrBefore(endDate, 'day')) {
            const dayOfWeek = weekStartsOnMonday ? (currentDay.weekday() + 6) % 7 : currentDay.weekday();
            const cellDate = currentDay.clone();

            const mapKey = `${cellDate.year()}-${cellDate.month()}`;
            if (!seenMonths.has(mapKey)) {
                if (cellDate.date() === 1) {
                    seenMonths.add(mapKey);
                    let labelCol = colIndex + 1;
                    const monthLabelId = `cpwn-heatmap-month-${widgetKey}-${cellDate.format('YYYY-MM')}`;
                    const monthLabelContainer = grid.createDiv({ cls: 'cpwn-heatmap-month-label-container' });
                    monthLabelContainer.id = monthLabelId;

                    const today = moment();
                    if (cellDate.isSame(today, 'month')) {
                        monthLabelContainer.addClass('cpwn-heatmap-current-month-label');
                    }

                    monthLabelContainer.createSpan({
                        cls: 'cpwn-heatmap-month-prefix',
                        text: cellDate.format('MMM')
                    });

                    monthLabelContainer.createSpan({ cls: 'cpwn-heatmap-date-suffix' });
                    monthLabelContainer.style.gridRow = '1';
                    monthLabelContainer.style.gridColumn = labelCol;
                }
            }

            const cell = grid.createDiv({ cls: 'cpwn-heatmap-cell' });
            cell.dataset.date = cellDate.format('YYYY-MM-DD');
            cell.dataset.monthLabelId = `cpwn-heatmap-month-${widgetKey}-${cellDate.format('YYYY-MM')}`;

            const weekType = weekStartsOnMonday ? 'isoWeek' : 'week';
            const startOfThisWeek = today.clone().startOf(weekType);
            const endOfThisWeek = today.clone().endOf(weekType);

            if (cellDate.isBetween(startOfThisWeek, endOfThisWeek, 'day', '[]')) {
                cell.addClass('cpwn-heatmap-current-week-cell');
            }
            if (cellDate.isSame(today, 'day')) {
                cell.addClass('cpwn-heatmap-today-cell');
            }

            cell.style.gridColumn = `${colIndex}`;
            cell.style.gridRow = `${dayOfWeek + 2}`;

            // --- EVENT LISTENER OPTIMIZATION ---
            // We attach the listeners ONCE. Inside the listener, we fetch
            // the data from 'this.liveHeatmapData' instead of the local closure variables.
            cell.addEventListener('mouseenter', (event) => {
                if (this.isPopupLocked) return;

                // 1. FETCH LIVE DATA
                const context = this.liveHeatmapData.get(widgetKey);
                if (!context) return;

                const { mainMap, options: liveOptions } = context;
                const dateKey = cell.dataset.date;

                window.clearTimeout(this.hideTimeout);
                this.hideFilePopup();

                this.hoverTimeout = window.setTimeout(() => {

                    let itemsOnDay;

                    if (widgetKey === 'taskcompletionheatmap' && liveOptions && liveOptions.completionMap instanceof Map) {
                        itemsOnDay = liveOptions.completionMap.get(dateKey) || [];
                    } else {
                        itemsOnDay = mainMap.get(dateKey) || [];
                    }

                    if (!itemsOnDay || itemsOnDay.length === 0) return;

                    // 3. BUILD POPUP 
                    var popupData = {};

                    if (itemsOnDay[0].description !== undefined) {
                        // Task logic
                        var filePaths = Array.from(new Set(itemsOnDay.map(function (task) { return task.path; })));
                        var filesOnDay = filePaths
                            .map(function (path) { return this.app.vault.getAbstractFileByPath(path); }.bind(this))
                            .filter(function (file) { return file instanceof TFile; });

                        var dailyNotes = [];
                        var createdNotes = [];
                        var modifiedNotes = [];
                        var assets = [];

                        filesOnDay.forEach(function (file) {
                            if (this.isDailyNote(file)) {
                                dailyNotes.push(file);
                            } else if (file.path && file.path.toLowerCase().endsWith('.md')) {
                                createdNotes.push(file);
                            } else {
                                assets.push(file);
                            }
                        }.bind(this));

                        popupData = {
                            tasks: itemsOnDay,
                            daily: dailyNotes,
                            created: createdNotes,
                            modified: modifiedNotes,
                            assets: assets
                        };
                    } else {
                        // File logic
                        var dailyNotes2 = [];
                        var createdNotes2 = [];
                        var modifiedNotes2 = [];
                        var assets2 = [];

                        itemsOnDay.forEach(function (file) {
                            if (this.isDailyNote(file)) {
                                dailyNotes2.push(file);
                            } else if (file.path && file.path.toLowerCase().endsWith('.md')) {
                                createdNotes2.push(file);
                            } else {
                                assets2.push(file);
                            }
                        }.bind(this));

                        popupData = {
                            daily: dailyNotes2,
                            created: createdNotes2,
                            modified: modifiedNotes2,
                            assets: assets2,
                            tasks: [],
                            suppressTaskFetch: true
                        };
                    }

                    if (widgetKey === 'taskcompletionheatmap') {
                        popupData.isCompletionHeatmap = true;
                    }

                    this.showFilePopup(cell, popupData, cellDate.toDate());
                }, this.plugin.settings.otherNoteHoverDelay);
            });

            cell.addEventListener('mouseleave', () => {
                window.clearTimeout(this.hoverTimeout);
                this.hideTimeout = window.setTimeout(() => {
                    this.hideFilePopup();
                }, this.plugin.settings.popupHideDelay);
            });

            cell.addEventListener("click", (event) => {
                if (this.isPopupLocked) return;

                // 1. FETCH LIVE DATA (same as mouseenter)
                const context = this.liveHeatmapData.get(widgetKey);
                if (!context) return;

                const { mainMap, options: liveOptions } = context;
                const dateKey = cell.dataset.date;

                let itemsOnDay;
                if (widgetKey === 'taskcompletionheatmap' && liveOptions && liveOptions.completionMap instanceof Map) {
                    itemsOnDay = liveOptions.completionMap.get(dateKey) || [];
                } else {
                    itemsOnDay = mainMap.get(dateKey) || [];
                }
                if (itemsOnDay.length === 0) return;

                // 2. Exactly 1 item → open immediately
                let uniqueFiles = [];
                if (itemsOnDay[0].description !== undefined) {
                    // Tasks → unique file paths (keep your existing logic)
                    const filePaths = Array.from(new Set(itemsOnDay.map(task => task.path)));
                    uniqueFiles = filePaths
                        .map(path => this.app.vault.getAbstractFileByPath(path))
                        .filter(file => file instanceof TFile);
                } else {
                    // Files/Custom tags → unique by OBJECT REFERENCE (not path)
                    const seenFiles = new Set();
                    uniqueFiles = itemsOnDay
                        .filter(file => {
                            if (!(file instanceof TFile)) return false;
                            if (seenFiles.has(file)) return false;  // Same file object = skip
                            seenFiles.add(file);
                            return true;
                        });
                }

                // Now check uniqueFiles.length (1 = direct open)
                if (uniqueFiles.length === 1) {
                    const file = uniqueFiles[0];
                    this.handleFileClick(file, event);
                    this.hideFilePopup();
                    event.stopPropagation();
                    return;
                }

                // 3. Multiple items → build popupData (EXACT copy from your mouseenter)
                var popupData = {};

                if (itemsOnDay[0].description !== undefined) {
                    // Task logic
                    var filePaths = Array.from(new Set(itemsOnDay.map(function (task) { return task.path; })));
                    var filesOnDay = filePaths
                        .map(function (path) { return this.app.vault.getAbstractFileByPath(path); }.bind(this))
                        .filter(function (file) { return file instanceof TFile; });

                    var dailyNotes = [];
                    var createdNotes = [];
                    var modifiedNotes = [];
                    var assets = [];

                    filesOnDay.forEach(function (file) {
                        if (this.isDailyNote(file)) {
                            dailyNotes.push(file);
                        } else if (file.path && file.path.toLowerCase().endsWith('.md')) {
                            createdNotes.push(file);
                        } else {
                            assets.push(file);
                        }
                    }.bind(this));

                    popupData = {
                        tasks: itemsOnDay,
                        daily: dailyNotes,
                        created: createdNotes,
                        modified: modifiedNotes,
                        assets: assets
                    };
                } else {
                    // File logic
                    var dailyNotes2 = [];
                    var createdNotes2 = [];
                    var modifiedNotes2 = [];
                    var assets2 = [];

                    itemsOnDay.forEach(function (file) {
                        if (this.isDailyNote(file)) {
                            dailyNotes2.push(file);
                        } else if (file.path && file.path.toLowerCase().endsWith('.md')) {
                            createdNotes2.push(file);
                        } else {
                            assets2.push(file);
                        }
                    }.bind(this));

                    popupData = {
                        daily: dailyNotes2,
                        created: createdNotes2,
                        modified: modifiedNotes2,
                        assets: assets2,
                        tasks: [],
                        suppressTaskFetch: true
                    };
                }

                if (widgetKey === 'taskcompletionheatmap') {
                    popupData.isCompletionHeatmap = true;
                }

                // 4. Show popup (same as mouseenter)
                this.showFilePopup(cell, popupData, cellDate.toDate(), this.plugin.settings.otherNoteHoverDelay);
                event.stopPropagation();
            });


            if (dayOfWeek === 6) {
                colIndex++;
            }
            currentDay.add(1, 'day');
        }

        grid.addEventListener('mouseover', (event) => {
            const cell = event.target.closest('.cpwn-heatmap-cell');

            if (currentHoveredCell && currentHoveredCell !== cell) {
                currentHoveredCell.classList.remove('is-hovered');
            }

            if (cell && cell.dataset.date) {
                cell.classList.add('is-hovered');
                currentHoveredCell = cell;

                const activeSuffix = grid.querySelector('.cpwn-heatmap-date-suffix.is-active');
                if (activeSuffix) {
                    activeSuffix.setText('');
                    activeSuffix.classList.remove('is-active');
                }

                const monthLabelId = cell.dataset.monthLabelId;
                const monthLabelContainer = document.getElementById(monthLabelId);

                if (monthLabelContainer) {
                    const dateSuffixEl = monthLabelContainer.querySelector('.cpwn-heatmap-date-suffix');
                    if (dateSuffixEl) {
                        const dateText = moment(cell.dataset.date).format('Do');
                        dateSuffixEl.setText(dateText);
                        dateSuffixEl.classList.add('is-active');
                    }
                }
            }
        });

        grid.addEventListener('mouseleave', () => {
            if (currentHoveredCell) {
                currentHoveredCell.classList.remove('is-hovered');
                currentHoveredCell = null;
            }

            const activeSuffix = grid.querySelector('.cpwn-heatmap-date-suffix.is-active');
            if (activeSuffix) {
                activeSuffix.setText('');
                activeSuffix.classList.remove('is-active');
            }
        });

        window.setTimeout(() => {
            const todayCell = grid.querySelector('.cpwn-heatmap-today-cell');


            if (todayCell) {
                // Calculate max possible scroll (rightmost edge)
                const maxScrollLeft = heatmapContainer.scrollWidth - heatmapContainer.clientWidth;

                // Calculate where 'today' is physically located in the big grid
                const todayLeft = todayCell.offsetLeft;

                // We want 'today' to be, say, 100px from the right edge of the VISIBLE container
                // Formula: ScrollPos = (Today's Position) - (Container Width) + (Desired Padding from Right)
                // Let's say we want 2 weeks (~40px) padding from the right:
                let targetScroll = todayLeft - heatmapContainer.clientWidth + 45;

                // Clamp it: Can't scroll past the actual end (maxScrollLeft)
                // But also ensure we don't underscroll if there's plenty of future space
                if (targetScroll > maxScrollLeft) targetScroll = maxScrollLeft;
                if (targetScroll < 0) targetScroll = 0;

                heatmapContainer.scrollLeft = targetScroll;
            }
            /*
            if (todayCell) {
                const scrollPos = todayCell.offsetLeft - (heatmapContainer.offsetWidth / 2) + (todayCell.offsetWidth / 2);
                heatmapContainer.scrollLeft = scrollPos;
            } else {
                heatmapContainer.scrollLeft = heatmapContainer.scrollWidth;
            }*/

        }, 150);

        // --- 3. INITIAL PAINT ---
        // We built the grid, now we apply the colors/counts using the helper.
        this.refreshHeatmapVisuals(widgetContainer, widgetKey);
    }


    refreshHeatmapVisuals(widgetContainer, widgetKey, modifiedFile = null) {
        const context = this.liveHeatmapData.get(widgetKey);
        if (!context) return;

        const { mainMap, colorSource, options } = context;

        // 1. Update Total Count Header 
        let totalCount = 0;
        for (const files of mainMap.values()) {
            totalCount += files.length;
        }

        const totalCountEl = widgetContainer.querySelector('.cpwn-heatmap-total-count');
        if (totalCountEl) {
            const newText = totalCount.toString();
            if (totalCountEl.textContent !== newText) {
                totalCountEl.textContent = newText;
            }
        }

        // 2. Determine target dates for Partial Update
        let targetDates = [];

        if (modifiedFile) {
            // Determine the date key based on the widget type and file properties
            if (widgetKey === 'dailynotesheatmap' && this.isDailyNote(modifiedFile)) {
                // For daily notes, try to parse the date from the filename
                const dateMatch = modifiedFile.basename.match(/\d{4}-\d{2}-\d{2}/);
                if (dateMatch) targetDates.push(dateMatch[0]);
            }
            else if (['regularnotesheatmap', 'assetsheatmap', 'allfilesheatmap'].includes(widgetKey)) {
                // For creation-based heatmaps, use the file's creation time
                if (modifiedFile.stat) {
                    targetDates.push(moment(modifiedFile.stat.ctime).format('YYYY-MM-DD'));
                }

                // Edge case: 'allfilesheatmap' contains both daily and regular notes.
                if (widgetKey === 'allfilesheatmap' && this.isDailyNote(modifiedFile)) {
                    const dateMatch = modifiedFile.basename.match(/\d{4}-\d{2}-\d{2}/);
                    if (dateMatch) targetDates.push(dateMatch[0]);
                }
            }
            else if (widgetKey.startsWith('custom-')) {

                // 1. Check Title Date (Common for daily/meeting notes)
                const userDateFormats = this.plugin.settings.customDateFormats ? this.plugin.settings.customDateFormats.split(',').map(f => f.trim()) : ['YYYY-MM-DD', 'DD-MM-YYYY'];
                const dateRegex = /(\d{4}-\d{2}-\d{2})|(\d{2}-\d{2}-\d{4})/;
                const match = modifiedFile.basename.match(dateRegex);

                if (match && match[0]) {
                    // Try parsing with user formats
                    // Note: moment(string, formats, strict)
                    const dateMoment = moment(match[0], userDateFormats, false); // False for non-strict to be safer
                    if (dateMoment.isValid()) {
                        targetDates.push(dateMoment.format('YYYY-MM-DD'));
                    } else {
                        // Fallback for standard ISO
                        const isoMoment = moment(match[0]);
                        if (isoMoment.isValid()) targetDates.push(isoMoment.format('YYYY-MM-DD'));
                    }
                }

                // 2. Check Creation Date 
                if (modifiedFile.stat) {
                    targetDates.push(moment(modifiedFile.stat.ctime).format('YYYY-MM-DD'));
                }
            }
        }


        // 3. Execute Update (Partial vs Full)
        if (targetDates.length > 0) {
            targetDates.forEach(dateKey => {
                const cell = widgetContainer.querySelector(`.cpwn-heatmap-cell[data-date="${dateKey}"]`);
                if (cell) {
                    // CHANGE: Pass widgetKey as the last argument
                    this._updateSingleCellVisuals(cell, dateKey, mainMap, colorSource, options, widgetKey);
                }
            });
        } else {
            // --- FULL UPDATE ---
            const cells = widgetContainer.querySelectorAll('.cpwn-heatmap-cell');
            cells.forEach(cell => {
                const dateKey = cell.dataset.date;
                if (dateKey) {
                    // CHANGE: Pass widgetKey as the last argument
                    this._updateSingleCellVisuals(cell, dateKey, mainMap, colorSource, options, widgetKey);
                }
            });
        }
        // --- SURGICAL UPDATE  ---
        /*targetDates.forEach(dateKey => {
            const cell = widgetContainer.querySelector(`.cpwn-heatmap-cell[data-date="${dateKey}"]`);
            if (cell) {
                this._updateSingleCellVisuals(cell, dateKey, mainMap, colorSource, options, widgetKey);
            }
        });
    } else {
        // --- FULL UPDATE (Fallback if no file provided or cold start) ---
        const cells = widgetContainer.querySelectorAll('.cpwn-heatmap-cell');
        cells.forEach(cell => {
            const dateKey = cell.dataset.date;
            if (dateKey) {
                this._updateSingleCellVisuals(cell, dateKey, mainMap, colorSource, options, widgetKey);
            }
        });
    }*/
    }

    /**
     * Helper to update the visuals of a single heatmap cell.
     */
    _updateSingleCellVisuals(cell, dateKey, mainMap, colorSource, options, widgetKey) {
        let finalColor = '';
        let countForColor = 0;
        let colorGradient = colorSource;
        let hasData = false;

        // ============================================================
        // 1. DETERMINE COUNT & GRADIENT SOURCE
        // ============================================================

        // --- CASE A: NEW Combined Heatmap ---
        if (widgetKey === 'combinedTaskHeatmap') {
            const { completionMap, upcomingMap, overdueMap, completionGradient, upcomingGradient, overdueGradient } = options;

            const cCount = completionMap?.get(dateKey)?.length || 0;
            const oCount = overdueMap?.get(dateKey)?.length || 0;
            const uCount = upcomingMap?.get(dateKey)?.length || 0;

            if (oCount > 0) {
                // Priority 1: Overdue Tasks
                countForColor = oCount;
                colorGradient = overdueGradient;
                hasData = true;
            } else if (uCount > 0) {
                // Priority 2: Upcoming/Due Tasks
                countForColor = uCount;
                colorGradient = upcomingGradient;
                hasData = true;
            } else if (cCount > 0) {
                // Priority 3: Completed Tasks
                countForColor = cCount;
                colorGradient = completionGradient;
                hasData = true;
            }
        }
        // --- CASE B: Existing Upcoming/Overdue Widget ---
        else if (options && options.overdueMap && options.upcomingMap) {
            const overdueTasksOnDay = options.overdueMap.get(dateKey);
            if (overdueTasksOnDay && overdueTasksOnDay.length > 0) {
                countForColor = overdueTasksOnDay.length;
                colorGradient = options.overdueGradient;
                hasData = true;
            } else {
                const upcomingTasksOnDay = options.upcomingMap.get(dateKey);
                if (upcomingTasksOnDay && upcomingTasksOnDay.length > 0) {
                    countForColor = upcomingTasksOnDay.length;
                    // For this widget, 'colorSource' passed in is usually the upcoming/open gradient
                    colorGradient = colorSource;
                    hasData = true;
                }
            }
        }
        // --- CASE C: Standard Heatmaps (Task Completion, Daily Notes, etc) ---
        else {
            let filesOnDay;
            // Handle special completion map if present
            if (widgetKey === 'taskcompletionheatmap' && options && options.completionMap) {
                filesOnDay = options.completionMap.get(dateKey);
            } else {
                filesOnDay = mainMap.get(dateKey);
            }

            if (filesOnDay && filesOnDay.length > 0) {
                countForColor = filesOnDay.length;
                colorGradient = colorSource;
                hasData = true;
            }
        }

        // ============================================================
        // 2. CALCULATE COLOR LEVEL (Your Custom Bucket Logic)
        // ============================================================

        if (hasData && countForColor > 0) {
            if (Array.isArray(colorGradient) && colorGradient.length > 0) {
                let level;
                if (countForColor >= 10) level = 4;
                else if (countForColor >= 6) level = 3;
                else if (countForColor >= 3) level = 2;
                else level = 1;

                finalColor = colorGradient[level - 1] || colorGradient[colorGradient.length - 1];
            } else {
                finalColor = colorGradient;
            }

            // Ensure interactive class is present
            cell.classList.add('is-interactive');
        } else {
            // Remove interactive class if no items
            cell.classList.remove('is-interactive');
        }

        // ============================================================
        // 3. APPLY STYLES
        // ============================================================

        if (finalColor) {
            if (cell.style.backgroundColor !== finalColor) {
                cell.style.setProperty('background-color', finalColor, 'important');
            }
        } else {
            // If previously colored, remove the style to revert to CSS default
            if (cell.style.backgroundColor) {
                cell.style.removeProperty('background-color');
            }
        }
    }

    // Helper to extract date from daily note filename
    getDateFromDailyNote(file) {
        // Assuming 'YYYY-MM-DD' format or similar that moment can parse strictly if configured
        // Using a simplified check based on standard daily note patterns
        const dateMatch = file.basename.match(/\d{4}-\d{2}-\d{2}/);
        return dateMatch ? dateMatch[0] : null;
    }


    setupReorderMode() {
        const isMac = Platform.isMacOS;
        const modifierKeyName = isMac ? "Option" : "Ctrl";

        const handleKeyDown = (e) => {
            // Use Alt key (Option on Mac) or Ctrl key (Control on Windows)
            const isModifierPressed = isMac ? e.altKey : e.ctrlKey;

            // Only activate if we're in pinned notes view AND custom sort is selected
            if (isModifierPressed && !this.isReorderModeActive && this.notesViewMode === 'pinned' && this.pinnedSortOrder === 'custom') {
                this.isReorderModeActive = true;
                this.populateNotes(); // Re-render to show handles
                //new Notice(`Reorder mode active: Hold ${modifierKeyName} and drag to rearrange.`);
            } else if (isModifierPressed && this.notesViewMode === 'pinned' && this.pinnedSortOrder !== 'custom') {
                // Show a message if the user tries to activate reorder mode when not in custom sort
                //new Notice('Switch to "Custom" sort order to enable drag-and-drop reordering.');
            }
        };

        const handleKeyUp = (e) => {
            const wasModifierReleased = isMac ? !e.altKey : !e.ctrlKey;

            if (wasModifierReleased && this.isReorderModeActive) {
                this.isReorderModeActive = false;
                this.populateNotes();
            }
        };

        // Register the listeners using Obsidian's API for proper cleanup
        this.registerDomEvent(document, 'keydown', handleKeyDown);
        this.registerDomEvent(document, 'keyup', handleKeyUp);
    }

    /**
    * Navigates the calendar to the current month with a smooth scroll animation
    * in the vertical view. It forces a re-render to ensure the target element
    * exists before scrolling.
    */
    async goToCurrentMonth() {
        const now = new Date();
        const currentMonthId = `cpwn-month-${now.getFullYear()}-${now.getMonth()}`;
        const currentMonthEl = this.verticalScrollerEl?.querySelector(`#${currentMonthId}`);

        if (this.isVerticalView) {
            // Check if the current month is visible in the viewport.
            const isCurrentMonthVisible = this.isElementInViewport(currentMonthEl);

            if (isCurrentMonthVisible) {
                // If visible, TOGGLE popup lock. 
                this.isPopupLocked = !this.isPopupLocked;
                this.todayBtn.classList.toggle('cpwn-popup-locked', this.isPopupLocked);
                this.updateTodayBtnAriaLabel();
            } else {
                // If NOT visible, NAVIGATE.
                if (currentMonthEl) {
                    currentMonthEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                } else {
                    // Fallback for very distant months: re-render and then scroll.
                    this.displayedMonth = new Date(now.getFullYear(), now.getMonth(), 1);
                    const popupState = this.isPopupLocked;
                    await this.render(); // Re-render to bring the month into the DOM
                    this.isPopupLocked = popupState; // Restore state
                    this.todayBtn.classList.toggle('cpwn-popup-locked', this.isPopupLocked);
                    this.updateTodayBtnAriaLabel();
                    window.setTimeout(() => {
                        const newCurrentMonthEl = this.verticalScrollerEl?.querySelector(`#${currentMonthId}`);
                        if (newCurrentMonthEl) {
                            newCurrentMonthEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                    }, 100);
                }
            }
        } else {
            // Horizontal view logic remains unchanged.
            const isAlreadyCurrentMonth = moment(this.displayedMonth).isSame(now, 'month');
            if (isAlreadyCurrentMonth) {
                this.isPopupLocked = !this.isPopupLocked;
                this.todayBtn.classList.toggle('cpwn-popup-locked', this.isPopupLocked);
                this.updateTodayBtnAriaLabel();
            } else {
                await this.changeMonth(0, true);
            }
        }
    }

    /**
     * Applies font size settings as CSS variables to the view's root element,
     * allowing all CSS rules to update dynamically.
     */
    applyFontSettings() {
        if (!this.containerEl) return;

        // Get values from settings, providing default fallbacks.
        const labelFontSize = this.plugin.settings.fontSize || '12px';
        const dayNumberFontSize = this.plugin.settings.dayNumberFontSize || '15px';

        // Set the CSS variables on the main container element for this view.
        this.containerEl.style.setProperty('--cpwn-calendar-label-font-size', labelFontSize);
        this.containerEl.style.setProperty('--cpwn-calendar-day-number-font-size', dayNumberFontSize);
    }


    /**
    * Parses custom alert times and returns clean text + alert data.
    * Supports:
    * 1. [alert:: YYYY-MM-DD HH:mm] or [alert:: HH:mm]
    * 2. ⏰ YYYY-MM-DD HH:mm or ⏰ HH:mm
    */
    parseAndStripAlerts(rawText, dueDate = null) {
        let cleanText = rawText;
        let alertTime = null;

        // Pattern 1: Dataview Alert with DATE and TIME - [alert:: 2025-11-25 10:00]
        const dvDateTimeRegex = /\[alert::\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\]/i;
        const dvDateTimeMatch = cleanText.match(dvDateTimeRegex);

        if (dvDateTimeMatch) {
            alertTime = {
                date: dvDateTimeMatch[1],
                time: dvDateTimeMatch[2],
                type: 'dataview',
                fullString: dvDateTimeMatch[0]
            };
            cleanText = cleanText.replace(dvDateTimeRegex, '').trim();
        }

        // Pattern 2: Dataview Alert with TIME ONLY - [alert:: 10:00]
        if (!alertTime) {
            const dvTimeOnlyRegex = /\[alert::\s*(\d{1,2}:\d{2})\]/i;
            const dvTimeOnlyMatch = cleanText.match(dvTimeOnlyRegex);

            if (dvTimeOnlyMatch && dueDate) {
                // Use the due date with the specified time
                const dueMoment = moment(dueDate);
                alertTime = {
                    date: dueMoment.format('YYYY-MM-DD'),
                    time: dvTimeOnlyMatch[1],
                    type: 'dataview',
                    fullString: dvTimeOnlyMatch[0],
                    usedDueDate: true // Flag to indicate we inferred the date
                };
                cleanText = cleanText.replace(dvTimeOnlyRegex, '').trim();
            }
        }

        // Pattern 3: Reminder Plugin with DATE and TIME - ⏰ 2025-11-25 10:00
        if (!alertTime) {
            const remDateTimeRegex = /⏰\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})/;
            const remDateTimeMatch = cleanText.match(remDateTimeRegex);

            if (remDateTimeMatch) {
                alertTime = {
                    date: remDateTimeMatch[1],
                    time: remDateTimeMatch[2],
                    type: 'reminder',
                    fullString: remDateTimeMatch[0]
                };
                cleanText = cleanText.replace(remDateTimeRegex, '').trim();
            }
        }

        // Pattern 4: Reminder Plugin with TIME ONLY - ⏰ 10:00
        if (!alertTime) {
            const remTimeOnlyRegex = /⏰\s*(\d{1,2}:\d{2})/;
            const remTimeOnlyMatch = cleanText.match(remTimeOnlyRegex);

            if (remTimeOnlyMatch && dueDate) {
                const dueMoment = moment(dueDate);
                alertTime = {
                    date: dueMoment.format('YYYY-MM-DD'),
                    time: remTimeOnlyMatch[1],
                    type: 'reminder',
                    fullString: remTimeOnlyMatch[0],
                    usedDueDate: true
                };
                cleanText = cleanText.replace(remTimeOnlyRegex, '').trim();
            }
        }

        // Always strip any remaining reminder/alert syntax, even if not captured
        cleanText = cleanText
            .replace(/\[alert::\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\]/gi, '')
            .replace(/\[alert::\s*(\d{1,2}:\d{2})\]/gi, '')
            .replace(/⏰\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})/g, '')
            .replace(/⏰\s*(\d{1,2}:\d{2})/g, '')
            .trim();

        return {
            text: cleanText,
            alert: alertTime
        };
    }


    async handleFileClick(file, event, navState = {}) {
        if (!file) return;

        const isAsset = file.extension.toLowerCase() !== 'md';
        const openInNewTabSetting = isAsset
            ? this.plugin.settings.assetsOpenAction === 'new-tab'
            : this.plugin.settings.notesOpenAction === 'new-tab';

        const forceNewLeaf = event.shiftKey || openInNewTabSetting;

        // The sourcePath MUST be the path of the file containing the link.
        const sourcePath = file.path;

        // The API requires the line number to be inside an 'eState' object.
        const openViewState = {};
        if (navState && navState.line !== undefined) {
            openViewState.eState = {
                line: navState.line,
                // 'active: true' ensures the new pane is focused, which is
                // necessary for scrolling and highlighting to occur.
                active: true
            };
        }

        // This API call now has the correct source path and the correct state structure.
        await this.app.workspace.openLinkText(
            file.path,
            sourcePath,
            forceNewLeaf,
            openViewState
        );
    }

    /**
     * Renders a single note item row in a given container.
     * @param {TFile} file The note file to render.
     * @param {HTMLElement} container The parent element to append the row to.
     */
    renderNoteItem(file, container) {
        const settings = this.plugin.settings;
        const searchInputEl = this.notesSearchInputEl;

        const row = container.createDiv({ cls: 'cpwn-note-row' });
        row.dataset.filePath = file.path;

        //if (this.notesViewMode === 'pinned') {
        row.addClass('cpwn-note-highlight-note-row');
        this.applyPinnedNoteColorToRow(file.path, row);
        //}

        // --- Mousedown flag for better drag-hover detection ---
        row.addEventListener('mousedown', () => {
            this.isMouseDown = true;
            this.hideFilePopup(); // Immediately hide any visible popup
        });

        // --- Drag-and-Drop Logic for Pinned Notes (Preserved) ---
        const isReorderable = this.notesViewMode === 'pinned' && this.pinnedSortOrder === 'custom';

        if (isReorderable && this.isReorderModeActive) {
            row.draggable = true;
            const dragHandle = row.createDiv({ cls: 'cpwn-drag-handle' });
            setIcon(dragHandle, 'grip-vertical');

            row.addEventListener('dragstart', (e) => {
                this.isDraggingNote = true;
                e.dataTransfer.setData('text/plain', file.path);
                e.dataTransfer.effectAllowed = 'move';
                window.setTimeout(() => row.addClass('dragging'), 0);
            });

            row.addEventListener('dragend', async () => {
                row.removeClass('dragging');
                this.isDraggingNote = false;
                await this.savePinnedOrder(container);
            });

            row.addEventListener('dragover', (e) => {
                e.preventDefault();
                const dragging = container.querySelector('.dragging');
                if (dragging && dragging !== row) {
                    const rect = row.getBoundingClientRect();
                    const isAfter = e.clientY > rect.top + rect.height / 2;
                    row.parentNode.insertBefore(dragging, isAfter ? row.nextSibling : row);
                }
            });
        } else {
            row.draggable = false;
        }

        // --- Build Row Visual Content (Preserved) ---
        const titleWrapper = row.createDiv({ cls: 'cpwn-note-title-wrapper' });

        if (settings.showNoteStatusDots) {
            const dot = titleWrapper.createDiv({ cls: 'cpwn-note-status-dot' });
            if (this.isDailyNote(file)) {
                dot.classList.add('cpwn-daily-note-dot');
                dot.style.setProperty('--daily-note-color', settings.dailyNoteDotColor);
            } else if (this.isWeeklyNote(file)) {
                dot.classList.add('cpwn-weekly-note-dot');
                dot.style.setProperty('--weekly-note-color', settings.weeklyNoteDotColor);

            } else {
                dot.addClass(isSameDay(new Date(file.stat.ctime), new Date(file.stat.mtime)) ? 'cpwn-note-status-dot-created' : 'cpwn-note-status-dot-modified');
            }
        }

        const titlePathWrapper = titleWrapper.createDiv({ cls: 'cpwn-note-title-path-wrapper' });
        titlePathWrapper.createDiv({ text: file.basename, cls: 'cpwn-note-title' });
        if (file.parent && file.parent.path !== '/') {
            titlePathWrapper.createDiv({ text: file.parent.path, cls: 'cpwn-note-path' });
        }

        row.createDiv({ text: formatDate(new Date(file.stat.mtime), 'DD-MM-YYYY'), cls: 'note-mod-date' });

        // --- APPLY UNIFIED EVENT HANDLER ---
        // This single call correctly handles popups and clicks for both desktop and mobile,
        // including the special long-press behavior for reorderable pinned notes.
        this.applyPopupTrigger(row, file, 'note');

        // --- Keyboard Navigation ---
        this.addKeydownListeners(row, searchInputEl);


        return row;
    }

    applyPinnedNoteColorToRow(path, existingRow) {
        const row = existingRow ||
            this.containerEl?.querySelector(`.cpwn-note-highlight-note-row[data-file-path="${path}"]`);
        if (!row) return;

        const colors = PINNED_HIGHLIGHT_COLORS;

        const map = this.plugin.settings.pinnedNoteColorsByPath || {};
        const colorId = map[path];
        const def = (colors)
            .find(c => c.id === colorId);

        row.classList.remove(
            'cpwn-note-highlight-color-row',
            'cpwn-note-highlight-color-bar',
            'cpwn-note-highlight-color-border'
        );
        row.style.removeProperty('--cpwn-note-highlight-color');

        if (!def) return;

        row.style.setProperty('--cpwn-note-highlight-color', def.rgba);

        const mode = this.plugin.settings.pinnedNoteColorMode || 'row';
        if (mode === 'row') {
            row.classList.add('cpwn-note-highlight-color-row');
        } else if (mode === 'bar') {
            row.classList.add('cpwn-note-highlight-color-bar');
        } else if (mode === 'border') {
            row.classList.add('cpwn-note-highlight-color-border');
        }
    }

    async savePinnedOrder(container) {

        const noteRows = container.querySelectorAll('.cpwn-note-row');
        const newOrder = Array.from(noteRows).map(row => row.dataset.filePath);

        // Update the settings with the new order
        this.plugin.settings.pinnedNotesCustomOrder = newOrder;

        // Set the active sort mode to 'custom' since a manual sort just happened
        this.pinnedSortOrder = 'custom';

        await this.plugin.saveSettings();

        // Refresh the view to ensure the header's sort indicator is updated
        await this.populateNotes();
    }

    /**
     * Formats a list of calendar events into a markdown string for template insertion.
     * @param {-} events 
     * @returns 
     */
    formatEventsForTemplate(events) {
        if (!events || events.length === 0) {
            return "";
        }

        // Retrieve the user-defined format from settings
        const formatString = this.plugin.settings.calendarEventsFormat || '- {{startTime}} - {{endTime}}: {{summary}}';

        // Sort events
        events.sort((a, b) => {
            if (a.isAllDay && !b.isAllDay) return -1;
            if (!a.isAllDay && b.isAllDay) return 1;
            if (a.isAllDay && b.isAllDay) return a.summary.localeCompare(b.summary);
            if (!a.startTime || !b.startTime) return 0;
            return a.startTime.localeCompare(b.startTime);
        });

        // Map each event to its formatted string
        const eventStrings = events.map(event => {
            let finalString;

            if (event.isAllDay) {
                // For all-day events, replace the time placeholders with "All-day"
                // This regex looks for {{startTime}}, optional whitespace, a separator, optional whitespace, and {{endTime}}
                const timePlaceholderRegex = /{{\s*startTime\s*}}.*{{\s*endTime\s*}}/;

                finalString = formatString.replace(timePlaceholderRegex, 'All-day');

                // Now, replace the summary as usual
                finalString = finalString.replace(/{{summary}}/g, event.summary || '');

            } else {
                // For timed events, use the original logic
                const startTime = event.startTime || '';
                const endTime = event.endTime || '';

                finalString = formatString
                    .replace(/{{startTime}}/g, startTime)
                    .replace(/{{endTime}}/g, endTime)
                    .replace(/{{summary}}/g, event.summary || '');
            }

            // Trim any leftover whitespace or dangling separators
            return finalString.replace(/\s*:\s*$/, '').replace(/\s*-\s*$/, '').trim();
        });

        // Join the array of event strings with a double newline
        const eventBody = eventStrings.join('\n\n');

        // Construct the final output
        return eventBody;
    }

    //Helper to check if the date has changed while the app was backgrounded
    async checkDateConsistency() {
        const currentDate = new Date().toDateString();
        if (this.lastKnownDate !== currentDate) {
            console.log("Date changed while backgrounded. Refreshing...");
            this.lastKnownDate = currentDate;

            // Clear caches
            this.lastTasksDashboardState = null;
            this.lastCreationState = null;
            this.fileToHeatmapCache.clear();

            // Force refresh
            if (this.activeTab === 'dashboard') {
                await this.populateDashboard(true);
            }
        }
    }

    /**
     * Schedules a refresh to occur at the next midnight.
     */
    scheduleDailyRefresh() {
        // Clear any existing timer to avoid duplicates
        if (this.dailyRefreshTimeout) {
            window.clearTimeout(this.dailyRefreshTimeout);
        }

        const now = moment();
        const endOfDay = moment().endOf('day');
        // Calculate milliseconds until the end of today, plus one to tick over to the new day
        const msUntilMidnight = endOfDay.diff(now) + 1;

        this.dailyRefreshTimeout = window.setTimeout(async () => {

            // Re-calculate all task due dates relative to the new "today"
            await this.buildTasksByDateMap();

            // Re-render the calendar to update heatmaps, badges, and today's highlight
            this.renderCalendar();

            // Invalidate the cache for BOTH dashboard views.
            // This ensures that even if the user isn't looking at them right now,
            // they will rebuild with the new date the next time they are opened.
            this.lastTasksDashboardState = null;
            this.lastCreationState = null;
            this.fileToHeatmapCache.clear();

            // If the user is currently looking at the tasks tab, refresh its view
            if (this.activeTab === 'tasks') {
                await this.populateTasks();
            }
            else if (this.activeTab === "dashboard") {
                // Force refresh to update relative dates (Today/Tomorrow/Overdue)
                await this.populateDashboard(true);
            }


            // IMPORTANT: Schedule the next refresh for the following day
            this.scheduleDailyRefresh();

        }, msUntilMidnight);
    }

    getViewType() { return VIEW_TYPE_PERIOD; }
    getDisplayText() { return "Calendar period week notes"; }
    getIcon() { return "calendar-check"; }

    async buildWeeklyNotesCache() {
        if (!this.plugin.settings.enableWeeklyNotes) return;
        this.existingWeeklyNotes.clear();
        const folderPath = this.plugin.settings.weeklyNoteFolder;
        const folder = this.app.vault.getAbstractFileByPath(folderPath);
        if (folder instanceof TFolder) {
            for (const file of folder.children) {
                if (file instanceof TFile && file.extension === 'md') {
                    this.existingWeeklyNotes.add(file.path);
                }
            }
        }
    }

    async refreshIcsEvents() {
        if (!ICAL) {
            console.error("ical.js library not bundled correctly.");
            return;
        }

        this.icsEventsByDate.clear();
        this.processedEventSignatures.clear();

        const icsUrl = this.plugin.settings.icsUrl;
        if (!this.plugin.settings.icsNetworkEnabled || !icsUrl) {
            if (this.isCalendarRendered) {
                this.renderCalendar();
            }
            return;
        }

        try {
            const response = await requestUrl({ url: icsUrl });
            const icalData = response.text;
            const calendar = new ICAL.Component(ICAL.parse(icalData));

            const icalEndDate = ICAL.Time.fromJSDate(moment().add(2, 'years').toDate());
            const icalStartDate = ICAL.Time.fromJSDate(moment().subtract(1, 'year').toDate());

            const events = calendar.getAllSubcomponents('vevent');
            for (const vevent of events) {
                const event = new ICAL.Event(vevent);

                if (!event) {
                    continue;
                }

                if (event.recurrenceId) {
                    this.addParsedEvent(event, false);
                } else if (event.isRecurring()) {
                    const iterator = event.iterator();
                    let next;
                    while (next = iterator.next()) {
                        if (next.compare(icalEndDate) > 0) break;
                        if (next.compare(icalStartDate) < 0) continue;

                        const occurrence = event.getOccurrenceDetails(next);
                        this.addParsedEvent(occurrence, true);
                    }
                } else {
                    this.addParsedEvent(event, false);
                }
            }
        } catch (error) {
            new Notice('Calendar period week notes - ICS error: ' + error.message, 10000);
            console.error("A detailed ICS parsing error occurred:", error);
        }

        if (this.isCalendarRendered) {
            this.renderCalendar();
        }
    }


    /**
     *  Adds a parsed ICAL event occurrence to the events map, handling de-duplication.
     *  This method uses a hybrid approach to de-duplication:
     *  - For recurring instances, it uses a combination of UID and recurrenceId.
     *  - For single events, it uses a content-based signature (summary, start, end).   
     * 
     * @param {*} occurrence 
     * @param {*} isRecurringInstance 
     * @returns 
     */
    addParsedEvent(occurrence, isRecurringInstance) {
        const item = isRecurringInstance ? occurrence.item : occurrence;

        if (!item) return;

        if (isRecurringInstance) {
            // For recurring instances, the UID is the UID of the parent event, and the
            // recurrenceId makes it unique. We create a signature from both.
            const recurrenceSignature = `${item.uid}:${occurrence.recurrenceId.toString()}`;
            if (this.processedEventSignatures.has(recurrenceSignature)) {
                return; // Skip duplicate recurring instance
            }
            this.processedEventSignatures.add(recurrenceSignature);
        } else {
            const singleEventSignature = `${item.summary}:${item.startDate.toString()}:${item.endDate.toString()}`;
            if (this.processedEventSignatures.has(singleEventSignature)) {
                return; // Skip duplicate single event
            }
            this.processedEventSignatures.add(singleEventSignature);
        }

        const startMoment = moment(occurrence.startDate ? occurrence.startDate.toJSDate() : item.startDate.toJSDate());
        const endMoment = moment(occurrence.endDate ? occurrence.endDate.toJSDate() : item.endDate.toJSDate());

        const isAllDay = item.startDate.isDate;
        if (isAllDay) {
            endMoment.subtract(1, 'second');
        }

        const eventData = {
            uid: item.uid,
            summary: item.summary,
            isAllDay: isAllDay,
            startTime: isAllDay ? null : startMoment.format('HH:mm'),
            endTime: isAllDay ? null : endMoment.format('HH:mm')
        };

        // Create a clone of the end date to avoid modifying the original.
        const loopEndDate = endMoment.clone();

        // If the event ends exactly at midnight, subtract one second for loop boundary calculations.
        // This prevents the event from "leaking" into the next day.
        if (!isAllDay && loopEndDate.hour() === 0 && loopEndDate.minute() === 0 && loopEndDate.second() === 0) {
            loopEndDate.subtract(1, 'second');
        }

        let currentDay = startMoment.clone().startOf('day');
        // Use the adjusted loopEndDate for the condition.
        while (currentDay.isSameOrBefore(loopEndDate.startOf('day'))) {
            const dateKey = currentDay.format('YYYY-MM-DD');
            if (!this.icsEventsByDate.has(dateKey)) {
                this.icsEventsByDate.set(dateKey, []);
            }
            // Final simple check to prevent adding the exact same object twice in the loop
            if (!this.icsEventsByDate.get(dateKey).some(e => e.uid === eventData.uid && e.summary === eventData.summary)) {
                this.icsEventsByDate.get(dateKey).push(eventData);
            }
            currentDay.add(1, 'day');
        }
    }

    async openWeeklyNote(dateInfo) {
        // --- Start of Debugging ---
        if (!dateInfo || typeof dateInfo.year === 'undefined') {
            console.error("Weekly Note Error: Invalid dateInfo object received.", dateInfo);
            new Notice("Could not create weekly note due to an internal error. Check console for details.");
            return;
        }
        // --- End of Debugging ---

        if (!this.plugin.settings.enableWeeklyNotes) return;

        const { weeklyNoteFolder, weeklyNoteTemplate, weeklyNoteFormat } = this.plugin.settings;

        // 1. Calculate all possible placeholder values from the data object
        const pweek = ((dateInfo.weekSinceStart - 1) % 52) + 1; // Calculate the week (1-52) in the period year
        const replacements = {
            YYYY: dateInfo.year,
            MM: String(dateInfo.month + 1).padStart(2, '0'),
            PN: "P" + dateInfo.period,
            PW: "W" + dateInfo.week,
            WKP: String(pweek).padStart(2, '0'),
            WKC: String(dateInfo.calendarWeek).padStart(2, '0')
        };

        // 2. Build the filename by replacing placeholders in the format string
        const fileName = weeklyNoteFormat.replace(/YYYY|MM|PN|PW|WKP|WKC/g, (match) => {
            // This ensures that if a value is somehow undefined, it won't break the filename.
            return replacements[match] !== undefined ? replacements[match] : match;
        });

        const path = `${weeklyNoteFolder}/${fileName}.md`;
        const file = this.app.vault.getAbstractFileByPath(path);

        if (file) {
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file);
        } else {
            new ConfirmationModal(this.app,
                "Create weekly note?",
                `A weekly note for "${fileName}" does not exist. Would you like to create it?`,
                async () => {
                    let fileContent = "";
                    const templateFile = this.app.vault.getAbstractFileByPath(weeklyNoteTemplate);
                    if (templateFile instanceof TFile) fileContent = await this.app.vault.read(templateFile);

                    if (!this.app.vault.getAbstractFileByPath(weeklyNoteFolder)) {
                        await this.app.vault.createFolder(weeklyNoteFolder);
                    }

                    const newFile = await this.app.vault.create(path, fileContent);
                    await this.buildWeeklyNotesCache();
                    this.renderCalendar();
                    const leaf = this.app.workspace.getLeaf(false);
                    await leaf.openFile(newFile);
                },
                "Yes, create it"
            ).open();
        }
    }

    generateMonthGrid(dateForMonth, targetBodyEl) {
        const { settings } = this.plugin;
        const today = new Date();
        const year = dateForMonth.getFullYear();
        const month = dateForMonth.getMonth();
        const firstDayOfMonth = new Date(year, month, 1);

        // --- 1. SETTINGS SYNC ---
        // Try to get settings from the Core Daily Notes plugin first for accuracy
        let folder = settings.dailyNotesFolder || "";
        let format = settings.dailyNoteDateFormat || "YYYY-MM-DD";

        const dailyNotesPlugin = this.app.internalPlugins.plugins['daily-notes'];
        if (dailyNotesPlugin && dailyNotesPlugin.enabled) {
            folder = dailyNotesPlugin.instance.options.folder || folder;
            format = dailyNotesPlugin.instance.options.format || format;
        }

        // --- 2. BUILD PATH CACHE (Fixed) ---
        // Store full paths instead of basenames to handle subfolders
        const existingFilePaths = new Set(this.app.vault.getMarkdownFiles().map(file => file.path));


        const startDayNumber = this.plugin.settings.weekStartDay === 'monday' ? 1 : 0;
        moment.updateLocale('en', { week: { dow: startDayNumber } });


        let dayOfWeek = firstDayOfMonth.getDay();


        let diff = dayOfWeek - startDayNumber;
        if (diff < 0) {
            diff += 7;
        }


        let currentDay = new Date(firstDayOfMonth);
        currentDay.setDate(firstDayOfMonth.getDate() - diff);


        const requiredRows = 6;
        for (let i = 0; i < requiredRows; i++) {
            const row = targetBodyEl.createEl("tr");


            if (settings.highlightCurrentWeek) {
                const todayMoment = moment();
                const startOfWeekMoment = moment(currentDay);
                if (todayMoment.weekYear() === startOfWeekMoment.weekYear() && todayMoment.week() === startOfWeekMoment.week()) {
                    row.addClass('current-week-row');
                }
            }


            const weekMoment = moment(new Date(currentDay));
            const isoWeek = weekMoment.isoWeek();
            const isoYear = weekMoment.isoWeekYear();
            const isoMonth = weekMoment.month();
            const periodWeekData = getPeriodWeek(new Date(currentDay), settings.startOfPeriod1Date);


            const dateInfoForWeek = {
                year: isoYear,
                month: isoMonth,
                period: periodWeekData.period,
                week: periodWeekData.week,
                calendarWeek: isoWeek,
                weekSinceStart: periodWeekData.weekSinceStart
            };


            const clickHandler = () => {
                this.openWeeklyNote(dateInfoForWeek);
            };


            let weeklyNoteExists = false;
            if (settings.enableWeeklyNotes) {
                const pweek = ((dateInfoForWeek.weekSinceStart - 1) % 52) + 1;
                const replacements = {
                    YYYY: dateInfoForWeek.year,
                    MM: String(dateInfoForWeek.month + 1).padStart(2, '0'),
                    PN: "P" + dateInfoForWeek.period,
                    PW: "W" + dateInfoForWeek.week,
                    WKP: String(pweek).padStart(2, '0'),
                    WKC: String(dateInfoForWeek.calendarWeek).padStart(2, '0')
                };
                const expectedFileName = settings.weeklyNoteFormat.replace(/YYYY|WKP|WKC|MM|PN|PW/g, match => replacements[match]);


                //console.log("Checking weekly note existence for:", expectedFileName);


                const expectedPath = `${settings.weeklyNoteFolder}/${expectedFileName}.md`;
                weeklyNoteExists = this.existingWeeklyNotes.has(expectedPath);


                //console.log(`Weekly note for ${expectedFileName} exists:`, weeklyNoteExists);
            }


            if (settings.showPWColumn) {
                const pwCell = row.createEl("td", { cls: "cpwn-pw-label-cell" });
                const pwContent = pwCell.createDiv({ cls: "cpwn-day-content" });
                pwContent.createDiv({ cls: "cpwn-day-number" }).setText(this.formatPW(periodWeekData.period, periodWeekData.week));


                if (this.plugin.settings.highlightTodayPWLabel) {
                    for (let d = 0; d < 7; d++) {
                        const checkDate = new Date(currentDay);
                        checkDate.setDate(currentDay.getDate() + d);
                        if (isSameDay(checkDate, today)) {
                            pwCell.addClass("today-pw-label");
                            break;
                        }
                    }
                }


                if (weeklyNoteExists && settings.showWeeklyNoteDot && !settings.showWeekNumbers) {
                    const dotsContainer = pwContent.createDiv({ cls: 'cpwn-dots-container' });
                    const layout = this.plugin.settings.calendarLayout || 'normal';
                    dotsContainer.classList.remove('layout-condensed', 'layout-normal', 'layout-spacious');
                    dotsContainer.classList.add(`layout-${layout}`);
                    dotsContainer.createDiv({ cls: 'cpwn-calendar-dot cpwn-weekly-note-dot' });
                }
                pwCell.addEventListener('click', clickHandler);


                const handleRowHoverEnter = () => {
                    if (this.plugin.settings.enableRowHighlight) {
                        row.classList.add('row-hover');
                    }
                };
                const handleRowHoverLeave = () => {
                    row.classList.remove('row-hover');
                };


                pwCell.addEventListener('mouseenter', handleRowHoverEnter);
                pwCell.addEventListener('mouseleave', handleRowHoverLeave);
            }


            if (settings.showWeekNumbers) {
                const weekNum = settings.weekNumberType === 'period' ? periodWeekData.weekSinceStart : isoWeek;
                const weekCell = row.createEl("td", { cls: "cpwn-week-number-cell" });
                const weekContent = weekCell.createDiv({ cls: "cpwn-day-content" });
                weekContent.createDiv({ cls: "cpwn-day-number" }).setText(weekNum.toString());


                weekCell.classList.add('cpwn-clickable');


                if (this.plugin.settings.highlightTodayPWLabel) {
                    for (let d = 0; d < 7; d++) {
                        const checkDate = new Date(currentDay);
                        checkDate.setDate(currentDay.getDate() + d);
                        if (isSameDay(checkDate, today)) {
                            weekCell.addClass("today-pw-label");
                            break;
                        }
                    }
                }


                if (weeklyNoteExists && settings.showWeeklyNoteDot) {
                    const dotsContainer = weekContent.createDiv({ cls: 'cpwn-dots-container' });
                    const layout = this.plugin.settings.calendarLayout || 'normal';
                    dotsContainer.classList.remove('layout-condensed', 'layout-normal', 'layout-spacious');
                    dotsContainer.classList.add(`layout-${layout}`);
                    dotsContainer.createDiv({ cls: 'cpwn-calendar-dot cpwn-weekly-note-dot' });
                }
                weekCell.addEventListener('click', clickHandler);


                const handleRowHoverEnter = () => {
                    if (this.plugin.settings.enableRowHighlight) {
                        row.classList.add('row-hover');
                    }
                };
                const handleRowHoverLeave = () => {
                    row.classList.remove('row-hover');
                };


                weekCell.addEventListener('mouseenter', handleRowHoverEnter);
                weekCell.addEventListener('mouseleave', handleRowHoverLeave);
            }


            for (let d = 0; d < 7; d++) {
                const dayDate = new Date(currentDay);
                dayDate.setDate(currentDay.getDate() + d);
                const isOtherMonth = dayDate.getMonth() !== month;
                const cell = row.createEl("td");



                if (d === 0 && this.plugin.settings.showPWColumnSeparator &&
                    (this.plugin.settings.showPWColumn || this.plugin.settings.showWeekNumbers)) {
                    cell.addClass('first-date-column');
                }



                const contentDiv = cell.createDiv("cpwn-day-content");
                const dayNumber = contentDiv.createDiv("cpwn-day-number");
                dayNumber.textContent = dayDate.getDate().toString();
                const dateKey = moment(dayDate).format("YYYY-MM-DD");
                const icsEventsForDay = this.icsEventsByDate.get(dateKey);
                const tasksForDay = this.tasksByDate.get(dateKey);
                const createdFiles = this.createdNotesMap.get(dateKey) || [];
                const modifiedFiles = this.modifiedNotesMap.get(dateKey) || [];
                const assetsCreated = this.assetCreationMap.get(dateKey) || [];

                // --- 3. PATH MATCHING LOGIC (Using Regex instead of external function) ---
                const dailyNoteFormatted = formatDate(dayDate, format);

                // Manually normalize: Join, replace // with /, remove leading /
                let rawPath = (folder ? folder + "/" : "") + dailyNoteFormatted + ".md";
                let expectedDailyPath = rawPath.replace(/\/+/g, '/');
                if (expectedDailyPath.startsWith('/')) expectedDailyPath = expectedDailyPath.substring(1);

                // Check if the specific file path exists
                const dailyNoteExists = existingFilePaths.has(expectedDailyPath);


                let totalTaskCount = tasksForDay ? tasksForDay.length : 0;
                const calendarEventCount = icsEventsForDay ? icsEventsForDay.length : 0;
                const eventIndicatorStyle = this.plugin.settings.calendarEventIndicatorStyle;



                if (eventIndicatorStyle === 'heatmap' || eventIndicatorStyle === 'badge') {
                    totalTaskCount += calendarEventCount;
                }



                const isToday = isSameDay(dayDate, today)
                if (totalTaskCount > 0) {
                    if (settings.taskIndicatorStyle === 'badge') {
                        contentDiv.createDiv({ cls: 'cpwn-task-count-badge', text: totalTaskCount.toString() });
                    } else if (settings.taskIndicatorStyle === 'heatmap') {
                        const shouldApplyHeatmap = !(isToday && settings.todayHighlightStyle === 'cell');



                        if (shouldApplyHeatmap) {
                            const startColor = parseRgbaString(settings.taskHeatmapStartColor);
                            const midColor = parseRgbaString(settings.taskHeatmapMidColor);
                            const endColor = parseRgbaString(settings.taskHeatmapEndColor);
                            const midPoint = settings.taskHeatmapMidpoint;
                            const maxPoint = settings.taskHeatmapMaxpoint;



                            if (startColor && midColor && endColor) {
                                let finalColor;
                                if (totalTaskCount >= maxPoint) { finalColor = settings.taskHeatmapEndColor; }
                                else if (totalTaskCount >= midPoint) { const factor = (totalTaskCount - midPoint) / (maxPoint - midPoint); finalColor = blendRgbaColors(midColor, endColor, factor); }
                                else { const divisor = midPoint - 1; const factor = divisor > 0 ? (totalTaskCount - 1) / divisor : 1; finalColor = blendRgbaColors(startColor, midColor, factor); }



                                contentDiv.classList.add('cpwn-heatmap-cell');
                                contentDiv.style.setProperty('--cpwn-heatmap-color', finalColor);



                                const isInHighlightedRow = settings.highlightCurrentWeek &&
                                    row.classList.contains('current-week-row');



                                if (isInHighlightedRow) {
                                    const borderColor = document.body.classList.contains('cpwn-theme-dark')
                                        ? settings.rowHighlightColorDark
                                        : settings.rowHighlightColorLight;
                                } else {
                                    contentDiv.style.border = `${this.plugin.settings.contentBorderWidth} solid var(--background-secondary)`;
                                }
                                contentDiv.addClass('cpwn-content-heatmap-cell-box');
                            }
                        }
                    }
                }

                if (isOtherMonth) dayNumber.addClass("cpwn-day-number-other-month");
                if (isSameDay(dayDate, today) && !isOtherMonth) cell.addClass("cpwn-today-cell");

                const dotsContainer = contentDiv.createDiv({ cls: 'cpwn-dots-container' });
                const layout = this.plugin.settings.calendarLayout || 'normal';

                dotsContainer.classList.remove('layout-condensed', 'layout-normal', 'layout-spacious');
                dotsContainer.classList.add(`layout-${layout}`);

                if (dailyNoteExists) { dotsContainer.createDiv({ cls: "cpwn-period-month-daily-note-dot cpwn-calendar-dot" }); }
                if (settings.showOtherNoteDot && createdFiles.length > 0) { dotsContainer.createDiv({ cls: 'cpwn-other-note-dot cpwn-calendar-dot' }); }
                if (settings.showModifiedFileDot && modifiedFiles.length > 0) { dotsContainer.createDiv({ cls: 'cpwn-modified-file-dot cpwn-calendar-dot' }); }
                if (settings.showAssetDot && assetsCreated.length > 0) { dotsContainer.createDiv({ cls: 'cpwn-asset-dot cpwn-calendar-dot' }); }
                if (settings.showTaskDot && totalTaskCount > 0) { dotsContainer.createDiv({ cls: 'cpwn-task-dot cpwn-calendar-dot' }); }

                if (eventIndicatorStyle === 'dot' && calendarEventCount > 0 || settings.showIcsDot && calendarEventCount > 0) {
                    dotsContainer.createDiv({ cls: 'cpwn-calendar-dot cpwn-ics-event-dot' });
                }

                const hasPopupContent = dailyNoteExists || (totalTaskCount > 0) || (createdFiles.length > 0) || (modifiedFiles.length > 0) || (assetsCreated.length > 0) || (calendarEventCount > 0);

                let dataToShow = {};
                if (hasPopupContent) {
                    // Use the calculated full path for retrieval
                    const dailyNoteFile = dailyNoteExists ? this.app.vault.getAbstractFileByPath(expectedDailyPath) : null;
                    dataToShow = {
                        tasks: tasksForDay,
                        daily: dailyNoteFile ? [dailyNoteFile] : [],
                        created: settings.showOtherNoteDot ? createdFiles : [],
                        modified: settings.showModifiedFileDot ? modifiedFiles : [],
                        assets: settings.showAssetDot ? assetsCreated : [],
                        ics: icsEventsForDay || [],
                    };
                }
                let longPressOccurred = false;
                let touchTimer = null;

                // --- 1. TOUCH HANDLING (Long Press) ---
                if (Platform.isMobile) {
                    cell.addEventListener('touchstart', (e) => {
                        longPressOccurred = false;
                        if (hasPopupContent) {
                            touchTimer = window.setTimeout(() => {
                                longPressOccurred = true;


                                // Shows popup AND sets state so next tap opens note
                                this.hideFilePopup();
                                this.showFilePopup(cell, dataToShow, dayDate, true);
                                this.activeHoverCell = cell;
                            }, 500);
                        }
                    });
                    const cancelLongPress = () => window.clearTimeout(touchTimer);
                    cell.addEventListener('touchend', cancelLongPress);
                    cell.addEventListener('touchmove', cancelLongPress);
                }

                // --- 2. MOUSE HOVER HANDLING (Desktop + iPad) ---
                if (hasPopupContent) {
                    const cellDate = dayDate;

                    cell.addEventListener('mouseenter', () => {
                        // Safety: Don't run hover logic on phones if Platform.isMobile is true
                        if (Platform.isMobile) return;

                        if (this.activeHoverCell !== cell) {
                            window.clearTimeout(this.hideTimeout);
                            window.clearTimeout(this.hoverTimeout);
                            this.hideFilePopup();
                            this.activeHoverCell = cell;
                        }

                        if (this.isPopupLocked || this.isMouseDown) return;

                        this.hoverTimeout = window.setTimeout(() => {
                            if (this.activeHoverCell !== cell) return;

                            const liveTasksForDay = this.allTasks.filter(task => {
                                const isDone = task.status.type === 'DONE';
                                if (isDone) {
                                    return task.done?.moment?.isSame(cellDate, 'day');
                                } else {
                                    const matchesStartDate = task.start?.moment?.isSame(cellDate, 'day');
                                    const matchesScheduledDate = task.scheduled?.moment?.isSame(cellDate, 'day');
                                    const matchesDueDate = task.due?.moment?.isSame(cellDate, 'day');
                                    return matchesStartDate || matchesScheduledDate || matchesDueDate;
                                }
                            });

                            const freshDataToShow = { ...dataToShow, tasks: liveTasksForDay };
                            this.showFilePopup(cell, freshDataToShow, cellDate, false);
                        }, this.plugin.settings.otherNoteHoverDelay);
                    });

                    cell.addEventListener('mouseleave', () => {
                        if (Platform.isMobile) return;

                        window.clearTimeout(this.hoverTimeout);

                        if (this.activeHoverCell === cell) {
                            this.hideTimeout = window.setTimeout(() => {
                                if (!this.isPopupLocked) {
                                    this.hideFilePopup();
                                    if (this.activeHoverCell === cell) {
                                        this.activeHoverCell = null;
                                    }
                                }
                            }, this.plugin.settings.popupHideDelay);
                        }
                    });
                }

                // --- 3. UNIFIED CLICK HANDLER ---
                cell.addEventListener('click', (event) => {
                    if (longPressOccurred) return;

                    const popupsEnabled = this.plugin.settings.listPopupTrigger !== 'none';

                    // --- MOBILE LOGIC ---
                    if (Platform.isMobile) {
                        if (!popupsEnabled) {
                            this.openDailyNote(dayDate);
                            return;
                        }



                        if (hasPopupContent) {
                            const isAlreadyOpen = (this.activeHoverCell === cell);



                            if (isAlreadyOpen) {
                                // SECOND TAP: Open Note
                                this.hideFilePopup();
                                this.openDailyNote(dayDate);
                            } else {
                                // FIRST TAP: Show Popup
                                event.preventDefault();
                                event.stopPropagation();



                                this.hideFilePopup();
                                this.showFilePopup(cell, dataToShow, dayDate, true);
                                this.activeHoverCell = cell;
                            }
                            return;
                        }
                    }
                    // --- DESKTOP / DEFAULT LOGIC ---
                    this.hideFilePopup();
                    this.openDailyNote(dayDate);
                });

                // --- ROW HIGHLIGHT ---
                cell.addEventListener('mouseenter', () => {
                    if (!this.plugin.settings.enableRowToDateHighlight) return;
                    const highlightColor = document.body.classList.contains('cpwn-theme-dark')
                        ? this.plugin.settings.rowHighlightColorDark
                        : this.plugin.settings.rowHighlightColorLight;
                    const row = cell.parentElement;
                    const allRows = Array.from(row.parentElement.children);
                    const rowIndex = allRows.indexOf(row);
                    const colIndex = Array.from(row.children).indexOf(cell);
                    const table = cell.closest('table');
                    for (let j = 0; j <= colIndex; j++) {
                        const cellToHighlight = row.children[j];
                        if (cellToHighlight) {
                            cellToHighlight.classList.add('cpwn-highlighted');
                            cellToHighlight.style.setProperty('--highlight-color', highlightColor);
                        }
                    }
                    for (let i = 0; i < rowIndex; i++) {
                        const priorRow = allRows[i];
                        const cellToHighlight = priorRow.children[colIndex];
                        if (cellToHighlight) {
                            cellToHighlight.classList.add('cpwn-highlighted');
                            cellToHighlight.style.setProperty('--highlight-color', highlightColor);
                        }
                    }
                    if (table) {
                        const headerRow = table.querySelector('thead tr');
                        if (headerRow) {
                            const headerCell = headerRow.children[colIndex];
                            if (headerCell) {
                                headerCell.classList.add('cpwn-highlighted');
                                headerCell.style.setProperty('--highlight-color', highlightColor);
                            }
                        }
                    }
                });
                cell.addEventListener('mouseleave', () => {
                    if (!this.plugin.settings.enableRowToDateHighlight) return;
                    const table = cell.closest('table');
                    if (table) {
                        const allCells = table.querySelectorAll('tbody td, thead th');
                        allCells.forEach(c => c.style.backgroundColor = '');
                    }
                });
            }
            currentDay.setDate(currentDay.getDate() + 7);
        }
    }



    /*generateMonthGrid(dateForMonth, targetBodyEl) {
        const { settings } = this.plugin;
        const today = new Date();
        const year = dateForMonth.getFullYear();
        const month = dateForMonth.getMonth();
        const firstDayOfMonth = new Date(year, month, 1);
        const folder = settings.dailyNotesFolder || "";
        const format = settings.dailyNoteDateFormat || "YYYY-MM-DD";
        const existingNotes = new Set(this.app.vault.getMarkdownFiles().filter(file => !folder || file.path.startsWith(folder + "/")).map(file => file.basename));

        const startDayNumber = this.plugin.settings.weekStartDay === 'monday' ? 1 : 0;
        moment.updateLocale('en', { week: { dow: startDayNumber } });

        let dayOfWeek = firstDayOfMonth.getDay();

        let diff = dayOfWeek - startDayNumber;
        if (diff < 0) {
            diff += 7;
        }

        let currentDay = new Date(firstDayOfMonth);
        currentDay.setDate(firstDayOfMonth.getDate() - diff);

        const requiredRows = 6;
        for (let i = 0; i < requiredRows; i++) {
            const row = targetBodyEl.createEl("tr");

            if (settings.highlightCurrentWeek) {
                const todayMoment = moment();
                const startOfWeekMoment = moment(currentDay);
                if (todayMoment.weekYear() === startOfWeekMoment.weekYear() && todayMoment.week() === startOfWeekMoment.week()) {
                    row.addClass('current-week-row');
                }
            }

            const weekMoment = moment(new Date(currentDay));
            const isoWeek = weekMoment.isoWeek();
            const isoYear = weekMoment.isoWeekYear();
            const isoMonth = weekMoment.month();
            const periodWeekData = getPeriodWeek(new Date(currentDay), settings.startOfPeriod1Date);

            const dateInfoForWeek = {
                year: isoYear,
                month: isoMonth,
                period: periodWeekData.period,
                week: periodWeekData.week,
                calendarWeek: isoWeek,
                weekSinceStart: periodWeekData.weekSinceStart
            };

            const clickHandler = () => {
                this.openWeeklyNote(dateInfoForWeek);
            };

            let weeklyNoteExists = false;
            if (settings.enableWeeklyNotes) {
                const pweek = ((dateInfoForWeek.weekSinceStart - 1) % 52) + 1;
                const replacements = {
                    YYYY: dateInfoForWeek.year,
                    MM: String(dateInfoForWeek.month + 1).padStart(2, '0'),
                    PN: "P" + dateInfoForWeek.period,
                    PW: "W" + dateInfoForWeek.week,
                    WKP: String(pweek).padStart(2, '0'),
                    WKC: String(dateInfoForWeek.calendarWeek).padStart(2, '0')
                };
                const expectedFileName = settings.weeklyNoteFormat.replace(/YYYY|WKP|WKC|MM|PN|PW/g, match => replacements[match]);

                //console.log("Checking weekly note existence for:", expectedFileName);

                const expectedPath = `${settings.weeklyNoteFolder}/${expectedFileName}.md`;
                weeklyNoteExists = this.existingWeeklyNotes.has(expectedPath);

                //console.log(`Weekly note for ${expectedFileName} exists:`, weeklyNoteExists);
            }

            if (settings.showPWColumn) {
                const pwCell = row.createEl("td", { cls: "cpwn-pw-label-cell" });
                const pwContent = pwCell.createDiv({ cls: "cpwn-day-content" });
                pwContent.createDiv({ cls: "cpwn-day-number" }).setText(this.formatPW(periodWeekData.period, periodWeekData.week));

                if (this.plugin.settings.highlightTodayPWLabel) {
                    for (let d = 0; d < 7; d++) {
                        const checkDate = new Date(currentDay);
                        checkDate.setDate(currentDay.getDate() + d);
                        if (isSameDay(checkDate, today)) {
                            pwCell.addClass("today-pw-label");
                            break;
                        }
                    }
                }

                if (weeklyNoteExists && settings.showWeeklyNoteDot && !settings.showWeekNumbers) {
                    const dotsContainer = pwContent.createDiv({ cls: 'cpwn-dots-container' });
                    const layout = this.plugin.settings.calendarLayout || 'normal';
                    dotsContainer.classList.remove('layout-condensed', 'layout-normal', 'layout-spacious');
                    dotsContainer.classList.add(`layout-${layout}`);
                    dotsContainer.createDiv({ cls: 'cpwn-calendar-dot cpwn-weekly-note-dot' });
                }
                pwCell.addEventListener('click', clickHandler);

                const handleRowHoverEnter = () => {
                    if (this.plugin.settings.enableRowHighlight) {
                        row.classList.add('row-hover');
                    }
                };
                const handleRowHoverLeave = () => {
                    row.classList.remove('row-hover');
                };

                pwCell.addEventListener('mouseenter', handleRowHoverEnter);
                pwCell.addEventListener('mouseleave', handleRowHoverLeave);
            }

            if (settings.showWeekNumbers) {
                const weekNum = settings.weekNumberType === 'period' ? periodWeekData.weekSinceStart : isoWeek;
                const weekCell = row.createEl("td", { cls: "cpwn-week-number-cell" });
                const weekContent = weekCell.createDiv({ cls: "cpwn-day-content" });
                weekContent.createDiv({ cls: "cpwn-day-number" }).setText(weekNum.toString());

                weekCell.classList.add('cpwn-clickable');

                if (this.plugin.settings.highlightTodayPWLabel) {
                    for (let d = 0; d < 7; d++) {
                        const checkDate = new Date(currentDay);
                        checkDate.setDate(currentDay.getDate() + d);
                        if (isSameDay(checkDate, today)) {
                            weekCell.addClass("today-pw-label");
                            break;
                        }
                    }
                }

                if (weeklyNoteExists && settings.showWeeklyNoteDot) {
                    const dotsContainer = weekContent.createDiv({ cls: 'cpwn-dots-container' });
                    const layout = this.plugin.settings.calendarLayout || 'normal';
                    dotsContainer.classList.remove('layout-condensed', 'layout-normal', 'layout-spacious');
                    dotsContainer.classList.add(`layout-${layout}`);
                    dotsContainer.createDiv({ cls: 'cpwn-calendar-dot cpwn-weekly-note-dot' });
                }
                weekCell.addEventListener('click', clickHandler);

                const handleRowHoverEnter = () => {
                    if (this.plugin.settings.enableRowHighlight) {
                        row.classList.add('row-hover');
                    }
                };
                const handleRowHoverLeave = () => {
                    row.classList.remove('row-hover');
                };

                weekCell.addEventListener('mouseenter', handleRowHoverEnter);
                weekCell.addEventListener('mouseleave', handleRowHoverLeave);
            }

            for (let d = 0; d < 7; d++) {
                const dayDate = new Date(currentDay);
                dayDate.setDate(currentDay.getDate() + d);
                const isOtherMonth = dayDate.getMonth() !== month;
                const cell = row.createEl("td");


                if (d === 0 && this.plugin.settings.showPWColumnSeparator &&
                    (this.plugin.settings.showPWColumn || this.plugin.settings.showWeekNumbers)) {
                    cell.addClass('first-date-column');
                }


                const contentDiv = cell.createDiv("cpwn-day-content");
                const dayNumber = contentDiv.createDiv("cpwn-day-number");
                dayNumber.textContent = dayDate.getDate().toString();
                const dateKey = moment(dayDate).format("YYYY-MM-DD");
                const icsEventsForDay = this.icsEventsByDate.get(dateKey);
                const tasksForDay = this.tasksByDate.get(dateKey);
                const createdFiles = this.createdNotesMap.get(dateKey) || [];
                const modifiedFiles = this.modifiedNotesMap.get(dateKey) || [];
                const assetsCreated = this.assetCreationMap.get(dateKey) || [];
                const dailyNoteFileName = formatDate(dayDate, format);
                const dailyNoteExists = existingNotes.has(dailyNoteFileName);


                let totalTaskCount = tasksForDay ? tasksForDay.length : 0;
                const calendarEventCount = icsEventsForDay ? icsEventsForDay.length : 0;
                const eventIndicatorStyle = this.plugin.settings.calendarEventIndicatorStyle;


                if (eventIndicatorStyle === 'heatmap' || eventIndicatorStyle === 'badge') {
                    totalTaskCount += calendarEventCount;
                }


                const isToday = isSameDay(dayDate, today)
                if (totalTaskCount > 0) {
                    if (settings.taskIndicatorStyle === 'badge') {
                        contentDiv.createDiv({ cls: 'cpwn-task-count-badge', text: totalTaskCount.toString() });
                    } else if (settings.taskIndicatorStyle === 'heatmap') {
                        const shouldApplyHeatmap = !(isToday && settings.todayHighlightStyle === 'cell');


                        if (shouldApplyHeatmap) {
                            const startColor = parseRgbaString(settings.taskHeatmapStartColor);
                            const midColor = parseRgbaString(settings.taskHeatmapMidColor);
                            const endColor = parseRgbaString(settings.taskHeatmapEndColor);
                            const midPoint = settings.taskHeatmapMidpoint;
                            const maxPoint = settings.taskHeatmapMaxpoint;


                            if (startColor && midColor && endColor) {
                                let finalColor;
                                if (totalTaskCount >= maxPoint) { finalColor = settings.taskHeatmapEndColor; }
                                else if (totalTaskCount >= midPoint) { const factor = (totalTaskCount - midPoint) / (maxPoint - midPoint); finalColor = blendRgbaColors(midColor, endColor, factor); }
                                else { const divisor = midPoint - 1; const factor = divisor > 0 ? (totalTaskCount - 1) / divisor : 1; finalColor = blendRgbaColors(startColor, midColor, factor); }


                                contentDiv.classList.add('cpwn-heatmap-cell');
                                contentDiv.style.setProperty('--cpwn-heatmap-color', finalColor);


                                const isInHighlightedRow = settings.highlightCurrentWeek &&
                                    row.classList.contains('current-week-row');


                                if (isInHighlightedRow) {
                                    const borderColor = document.body.classList.contains('cpwn-theme-dark')
                                        ? settings.rowHighlightColorDark
                                        : settings.rowHighlightColorLight;
                                } else {
                                    contentDiv.style.border = `${this.plugin.settings.contentBorderWidth} solid var(--background-secondary)`;
                                }
                                contentDiv.addClass('cpwn-content-heatmap-cell-box');
                            }
                        }
                    }
                }

                if (isOtherMonth) dayNumber.addClass("cpwn-day-number-other-month");
                if (isSameDay(dayDate, today) && !isOtherMonth) cell.addClass("cpwn-today-cell");

                const dotsContainer = contentDiv.createDiv({ cls: 'cpwn-dots-container' });
                const layout = this.plugin.settings.calendarLayout || 'normal';

                dotsContainer.classList.remove('layout-condensed', 'layout-normal', 'layout-spacious');
                dotsContainer.classList.add(`layout-${layout}`);


                if (dailyNoteExists) { dotsContainer.createDiv({ cls: "cpwn-period-month-daily-note-dot cpwn-calendar-dot" }); }
                if (settings.showOtherNoteDot && createdFiles.length > 0) { dotsContainer.createDiv({ cls: 'cpwn-other-note-dot cpwn-calendar-dot' }); }
                if (settings.showModifiedFileDot && modifiedFiles.length > 0) { dotsContainer.createDiv({ cls: 'cpwn-modified-file-dot cpwn-calendar-dot' }); }
                if (settings.showAssetDot && assetsCreated.length > 0) { dotsContainer.createDiv({ cls: 'cpwn-asset-dot cpwn-calendar-dot' }); }
                if (settings.showTaskDot && totalTaskCount > 0) { dotsContainer.createDiv({ cls: 'cpwn-task-dot cpwn-calendar-dot' }); }


                if (eventIndicatorStyle === 'dot' && calendarEventCount > 0 || settings.showIcsDot && calendarEventCount > 0) {
                    dotsContainer.createDiv({ cls: 'cpwn-calendar-dot cpwn-ics-event-dot' });
                }

                const hasPopupContent = dailyNoteExists || (totalTaskCount > 0) || (createdFiles.length > 0) || (modifiedFiles.length > 0) || (assetsCreated.length > 0) || (calendarEventCount > 0);

                let dataToShow = {};
                if (hasPopupContent) {
                    const dailyNoteFile = dailyNoteExists ? this.app.vault.getAbstractFileByPath(folder ? `${folder}/${dailyNoteFileName}.md` : `${dailyNoteFileName}.md`) : null;
                    dataToShow = {
                        tasks: tasksForDay,
                        daily: dailyNoteFile ? [dailyNoteFile] : [],
                        created: settings.showOtherNoteDot ? createdFiles : [],
                        modified: settings.showModifiedFileDot ? modifiedFiles : [],
                        assets: settings.showAssetDot ? assetsCreated : [],
                        ics: icsEventsForDay || [],
                    };
                }

                let longPressOccurred = false;
                let touchTimer = null;

                // --- 1. TOUCH HANDLING (Long Press) ---
                if (Platform.isMobile) {
                    cell.addEventListener('touchstart', (e) => {
                        longPressOccurred = false;
                        if (hasPopupContent) {
                            touchTimer = window.setTimeout(() => {
                                longPressOccurred = true;

                                // Shows popup AND sets state so next tap opens note
                                this.hideFilePopup();
                                this.showFilePopup(cell, dataToShow, dayDate, true);
                                this.activeHoverCell = cell;

                            }, 500);
                        }
                    });
                    const cancelLongPress = () => window.clearTimeout(touchTimer);
                    cell.addEventListener('touchend', cancelLongPress);
                    cell.addEventListener('touchmove', cancelLongPress);
                }

                // --- 2. MOUSE HOVER HANDLING (Desktop + iPad) ---
                if (hasPopupContent) {
                    const cellDate = dayDate;

                    cell.addEventListener('mouseenter', () => {
                        // Safety: Don't run hover logic on phones if Platform.isMobile is true
                        if (Platform.isMobile) return;

                        if (this.activeHoverCell !== cell) {
                            window.clearTimeout(this.hideTimeout);
                            window.clearTimeout(this.hoverTimeout);
                            this.hideFilePopup();
                            this.activeHoverCell = cell;
                        }

                        if (this.isPopupLocked || this.isMouseDown) return;

                        this.hoverTimeout = window.setTimeout(() => {
                            if (this.activeHoverCell !== cell) return;

                            const liveTasksForDay = this.allTasks.filter(task => {
                                const isDone = task.status.type === 'DONE';
                                if (isDone) {
                                    return task.done?.moment?.isSame(cellDate, 'day');
                                } else {
                                    const matchesStartDate = task.start?.moment?.isSame(cellDate, 'day');
                                    const matchesScheduledDate = task.scheduled?.moment?.isSame(cellDate, 'day');
                                    const matchesDueDate = task.due?.moment?.isSame(cellDate, 'day');
                                    return matchesStartDate || matchesScheduledDate || matchesDueDate;
                                }
                            });


                            const freshDataToShow = { ...dataToShow, tasks: liveTasksForDay };
                            this.showFilePopup(cell, freshDataToShow, cellDate, false);


                        }, this.plugin.settings.otherNoteHoverDelay);
                    });


                    cell.addEventListener('mouseleave', () => {
                        if (Platform.isMobile) return;


                        window.clearTimeout(this.hoverTimeout);


                        if (this.activeHoverCell === cell) {
                            this.hideTimeout = window.setTimeout(() => {
                                if (!this.isPopupLocked) {
                                    this.hideFilePopup();
                                    if (this.activeHoverCell === cell) {
                                        this.activeHoverCell = null;
                                    }
                                }
                            }, this.plugin.settings.popupHideDelay);
                        }
                    });
                }

                // --- 3. UNIFIED CLICK HANDLER ---
                cell.addEventListener('click', (event) => {
                    if (longPressOccurred) return;


                    const popupsEnabled = this.plugin.settings.listPopupTrigger !== 'none';


                    // --- MOBILE LOGIC ---
                    if (Platform.isMobile) {
                        if (!popupsEnabled) {
                            this.openDailyNote(dayDate);
                            return;
                        }


                        if (hasPopupContent) {
                            const isAlreadyOpen = (this.activeHoverCell === cell);


                            if (isAlreadyOpen) {
                                // SECOND TAP: Open Note
                                this.hideFilePopup();
                                this.openDailyNote(dayDate);
                            } else {
                                // FIRST TAP: Show Popup
                                event.preventDefault();
                                event.stopPropagation();


                                this.hideFilePopup();
                                this.showFilePopup(cell, dataToShow, dayDate, true);
                                this.activeHoverCell = cell;
                            }
                            return;
                        }
                    }


                    // --- DESKTOP / DEFAULT LOGIC ---
                    this.hideFilePopup();
                    this.openDailyNote(dayDate);
                });


                // --- ROW HIGHLIGHT ---
                cell.addEventListener('mouseenter', () => {
                    if (!this.plugin.settings.enableRowToDateHighlight) return;
                    const highlightColor = document.body.classList.contains('cpwn-theme-dark')
                        ? this.plugin.settings.rowHighlightColorDark
                        : this.plugin.settings.rowHighlightColorLight;
                    const row = cell.parentElement;
                    const allRows = Array.from(row.parentElement.children);
                    const rowIndex = allRows.indexOf(row);
                    const colIndex = Array.from(row.children).indexOf(cell);
                    const table = cell.closest('table');
                    for (let j = 0; j <= colIndex; j++) {
                        const cellToHighlight = row.children[j];
                        if (cellToHighlight) {
                            cellToHighlight.classList.add('cpwn-highlighted');
                            cellToHighlight.style.setProperty('--highlight-color', highlightColor);
                        }
                    }
                    for (let i = 0; i < rowIndex; i++) {
                        const priorRow = allRows[i];
                        const cellToHighlight = priorRow.children[colIndex];
                        if (cellToHighlight) {
                            cellToHighlight.classList.add('cpwn-highlighted');
                            cellToHighlight.style.setProperty('--highlight-color', highlightColor);
                        }
                    }
                    if (table) {
                        const headerRow = table.querySelector('thead tr');
                        if (headerRow) {
                            const headerCell = headerRow.children[colIndex];
                            if (headerCell) {
                                headerCell.classList.add('cpwn-highlighted');
                                headerCell.style.setProperty('--highlight-color', highlightColor);
                            }
                        }
                    }
                });
                cell.addEventListener('mouseleave', () => {
                    if (!this.plugin.settings.enableRowToDateHighlight) return;
                    const table = cell.closest('table');
                    if (table) {
                        const allCells = table.querySelectorAll('tbody td, thead th');
                        allCells.forEach(c => c.style.backgroundColor = '');
                    }
                });
            }


            currentDay.setDate(currentDay.getDate() + 7);
        }
    }*/

    /**
     * Finds all markdown files that link to or embed the given asset file.
     * @param {TFile} assetFile - The asset file to find backlinks for.
     * @returns {Promise<TFile[]>} A promise that resolves to an array of markdown files linking to the asset.
     */
    async findAssetBacklinks(assetFile) {
        const backlinks = [];
        const markdownFiles = this.app.vault.getMarkdownFiles();

        for (const mdFile of markdownFiles) {
            const cache = this.app.metadataCache.getFileCache(mdFile);
            if (!cache) continue;

            const linksAndEmbeds = [...(cache.embeds || []), ...(cache.links || [])];

            for (const ref of linksAndEmbeds) {
                const linkedFile = this.app.metadataCache.getFirstLinkpathDest(ref.link, mdFile.path);
                if (linkedFile && linkedFile.path === assetFile.path) {
                    backlinks.push(mdFile);
                    break; // Move to the next file once a link is found
                }
            }
        }
        return backlinks;
    }

    isWeeklyNote(file) {
        if (!this.plugin.settings.enableWeeklyNotes || !(file instanceof TFile)) {
            return false;
        }
        // A file is considered a weekly note if it's inside the specified folder.
        return file.parent?.path === this.plugin.settings.weeklyNoteFolder;
    }

    /**
    * Attaches touch event listeners for mobile swipe gestures.
    * @param {HTMLElement} calendarEl The element to listen for 'swipe up' on.
    * @param {HTMLElement} headerEl The element to listen for 'swipe down' on.
    */
    attachSwipeListeners(calendarEl, headerEl) {
        const swipeThreshold = 50;
        let startY = 0;
        let startX = 0;
        let isDragging = false;
        let dragTarget = null; // To know which element started the drag

        const handleDragStart = (e) => {
            isDragging = true;
            dragTarget = e.currentTarget; // Store if drag started on calendar or header
            startY = e.touches ? e.touches[0].clientY : e.clientY;
            startX = e.touches ? e.touches[0].clientX : e.clientX;

            // Add the 'end' listeners to the window to catch drags that end outside the element
            window.addEventListener('mouseup', handleDragEnd, { once: true });
            window.addEventListener('touchend', handleDragEnd, { once: true });
        };

        const handleDragEnd = (e) => {
            if (!isDragging) return;
            isDragging = false;

            const endY = e.changedTouches ? e.changedTouches[0].clientY : e.clientY;
            const endX = e.changedTouches ? e.changedTouches[0].clientX : e.clientX;
            const deltaY = startY - endY;
            const deltaX = Math.abs(startX - endX);

            // Check if it's a predominantly vertical swipe
            if (Math.abs(deltaY) > swipeThreshold && Math.abs(deltaY) > deltaX) {
                // Swipe Up on Calendar Body: Hide Calendar
                if (dragTarget === calendarEl && deltaY > 0 && !this.isCalendarCollapsed) {
                    this.calendarWasCollapsedForEditing = false;
                    this.toggleCalendar(true); // Collapse
                }
                // Swipe Down on Header: Show Calendar
                else if (dragTarget === headerEl && deltaY < 0 && this.isCalendarCollapsed) {
                    this.calendarWasCollapsedForEditing = false;
                    this.toggleCalendar(false); // Use the helper

                    this.blurActiveInput();   // Explicitly dismiss the keyboard
                }
                else if (this.app.isMobile && dragTarget === calendarEl && deltaY < -80) { // A longer swipe down gesture
                    this.isVerticalView = true;
                    this.render(); // Re-render the entire view to switch to vertical mode
                }
            }
        };

        // Attach start listeners for both mouse and touch to both elements
        calendarEl.addEventListener('mousedown', handleDragStart);
        calendarEl.addEventListener('touchstart', handleDragStart, { passive: true });
        headerEl.addEventListener('mousedown', handleDragStart);
        headerEl.addEventListener('touchstart', handleDragStart, { passive: true });
    }

    /**
     * Checks if a file is an image based on its extension.
     * @param {TFile} file The file to check.
     * @returns {boolean} True if the file is a common image type.
     */
    isImageAsset(file) {
        const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'];
        return imageExtensions.includes(file.extension.toLowerCase());
    }

    /**
     * Dynamically generates the label for a tab, including icon and/or text based on settings.
     * @param {HTMLElement} container The HTML element to populate with the label.
     * @param {string} key The key of the tab (e.g., 'notes', 'scratch').
     */
    getTabLabel(container, key) {
        container.empty(); // Clear previous content

        const isMobile = Platform.isMobile;
        const displayMode = isMobile ? this.plugin.settings.mobileTabDisplayMode : this.plugin.settings.tabDisplayMode;

        const icons = this.plugin.settings.tabIcons || DEFAULT_SETTINGS.tabIcons;
        const textLabels = {
            scratch: "Scratchpad",
            notes: "Notes",
            pinned: "Pinned",
            tasks: "Tasks",
            assets: "Assets",
            fileCreationDashboard: "Dashboard",
            tasksDashboard: "Dashboard"
        };

        let iconName = '';
        let text = '';

        if (key === 'notes') {
            const mode = this.notesViewMode;
            iconName = mode === 'pinned' ? icons.pinned : icons.notes;
            text = mode === 'pinned' ? textLabels.pinned : textLabels.notes;
        }
        else if (key === 'tasks') {
            const groupBy = this.plugin.settings.taskGroupBy;
            iconName = groupBy === 'tag' ? 'circle-check' : icons.tasks;
            text = groupBy === 'tag' ? "Tasks" : "Tasks";
        }
        else if (key === 'assets') {
            iconName = this.isAssetsGridView ? 'image' : 'file-image';
            text = textLabels[key];
        } else if (key === 'dashboard') {
            // Dynamically set both icon and text based on the current dashboard view mode
            if (this.dashboardViewMode === 'creation') {
                iconName = 'layout-grid';
                text = textLabels.fileCreationDashboard;
            } else { // Assumes 'tasks' view

                //iconName = 'chart-bar-big';
                iconName = 'layout-list';
                text = textLabels.tasksDashboard;
            }
        }
        else {
            iconName = icons[key];
            text = textLabels[key];
        }

        if (displayMode.includes("icon")) {
            const iconEl = container.createDiv({ cls: 'cpwn-tab-icon' });
            setIcon(iconEl, iconName || 'file-question');
        }

        if (displayMode.toLowerCase().includes("text")) {
            container.createSpan({ cls: 'tab-text', text: text || '' });
        }
    }

    getCoreDailyNotesConfig() {
        // Fallback to your plugin settings
        let folder = this.plugin.settings.dailyNotesFolder || "";
        let format = this.plugin.settings.dailyNoteDateFormat || "YYYY-MM-DD";

        // Prefer core Daily Notes plugin config if enabled
        const dailyNotesPlugin = this.app.internalPlugins?.plugins?.['daily-notes'];
        if (dailyNotesPlugin?.enabled && dailyNotesPlugin?.instance?.options) {
            folder = dailyNotesPlugin.instance.options.folder ?? folder;
            format = dailyNotesPlugin.instance.options.format ?? format;
        }

        // Normalize folder: no trailing slash, no leading slash
        folder = (folder || "").replace(/\/+$/g, "").replace(/^\/+/g, "");
        return { folder, format };
    }

    getDailyNoteMomentFromFile(file) {
        if (!file || file.extension !== 'md') return null;

        const { folder, format } = this.getCoreDailyNotesConfig();

        // Build a parseable string that matches the daily note *format*.
        // If format contains subfolders (YYYY/MM/DD), we must parse using the relative path, not basename.
        let rel = null;

        if (folder) {
            const prefix = folder + '/';
            if (!file.path.startsWith(prefix)) return null;
            rel = file.path.substring(prefix.length);
        } else {
            // Folder is root; allow subfolders driven by the format itself.
            rel = file.path;
        }

        // Strip extension
        rel = rel.replace(/\.md$/i, "");

        // Try strict parse with the configured format
        const m1 = moment(rel, format, true);
        if (m1.isValid()) return m1;

        // Fallback: if the format is filename-only but user has daily note files that still parse by basename
        const m2 = moment(file.basename, format, true);
        if (m2.isValid()) return m2;

        return null;
    }


    /**
     * Determines if a file is a daily note based on its name format and location.
     * @param {TFile} file The file to check.
     * @returns {boolean} True if the file matches the daily note criteria.
     */
    isDailyNote(file) {
        const m = this.getDailyNoteMomentFromFile(file);
        return !!(m && m.isValid());
    }

    /*
    isDailyNote(file) {
        const settings = this.plugin.settings;
        const dailyNoteFolder = settings.dailyNotesFolder;
        const format = settings.dailyNoteDateFormat || "YYYY-MM-DD";

        // Check if the filename strictly matches the daily note date format.
        const isNameCorrect = moment(file.basename, format, true).isValid();
        if (!isNameCorrect) {
            return false;
        }

        // If a daily notes folder is specified, check if the file is directly inside it.
        if (dailyNoteFolder) {
            return file.parent?.path === dailyNoteFolder;
        }

        // If no folder is set, the file must be in the vault's root directory.
        return file.parent?.path === '/';
    }*/

    /**
     * Toggles the scratchpad between edit and preview mode and triggers a re-render.
     */
    toggleScratchpadView() {
        this.isScratchpadPreview = !this.isScratchpadPreview;
        // The button state and content visibility are handled by the render method.
        this.renderScratchpadContent();
    }

    /**
     * Processes date placeholders in a string and replaces them with formatted dates.
     * Also handles a cursor position marker.
     * @param {string} formatString The string containing placeholders like {today}, {monday}, {date}+7, and a cursor marker '|'.
     * @returns {{text: string, cursorOffset: number}} The processed string and the calculated final cursor position.
     */
    processDatePlaceholders(formatString) {
        const cursorMarker = '|';
        let cursorOffset = -1;

        // Find the cursor marker's position and remove it for processing.
        const markerIndex = formatString.indexOf(cursorMarker);
        if (markerIndex !== -1) {
            cursorOffset = markerIndex;
            formatString = formatString.replace(cursorMarker, '');
        }

        // Process date placeholders using a regex.
        const processedText = formatString.replace(/{([^}]+)}/g, (match, tag) => {
            const now = moment();
            tag = tag.toLowerCase().trim();

            if (tag === 'today') return now.format('YYYY-MM-DD');
            if (tag === 'tomorrow') return now.add(1, 'day').format('YYYY-MM-DD');

            const weekdays = { 'sunday': 0, 'monday': 1, 'tuesday': 2, 'wednesday': 3, 'thursday': 4, 'friday': 5, 'saturday': 6 };
            if (tag in weekdays) {
                const targetDay = weekdays[tag];
                const currentDay = now.day();
                let daysToAdd = targetDay - currentDay;
                if (daysToAdd <= 0) {
                    daysToAdd += 7; // Find the *next* instance of the day.
                }
                return now.add(daysToAdd, 'days').format('YYYY-MM-DD');
            }

            const dynamicDateMatch = tag.match(/^date\s*([+-])\s*(\d+)/);
            if (dynamicDateMatch) {
                const operator = dynamicDateMatch[1];
                const amount = parseInt(dynamicDateMatch[2], 10);
                return operator === '+' ? now.add(amount, 'days').format('YYYY-MM-DD') : now.subtract(amount, 'days').format('YYYY-MM-DD');
            }

            return match; // Return original match if no placeholder is recognized.
        });

        // If the cursor marker wasn't found, set the offset to the end of the text.
        if (cursorOffset === -1) {
            cursorOffset = processedText.length;
        }

        return { text: processedText, cursorOffset: cursorOffset };
    }

    /**
     * populates `this.tasksByDate` map for quick lookups by the calendar view.
     */
    async buildTasksByDateMap() {

        this.tasksByDate.clear();
        this.fileToTaskDates.clear();

        // The 'this.allTasks' property is now the single source of truth,
        // populated with the official Task objects from the plugin API.
        for (const task of this.allTasks) {
            // We only care about incomplete tasks that have a valid due date.
            // The Tasks API uses status.type: 'TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'
            const isCompletedOrCancelled = task.status.type === 'DONE' || task.status.type === 'CANCELLED';

            const dueMoment = this.getTaskDueMoment(task);
            if (!isCompletedOrCancelled && dueMoment) {
                const dateKey = dueMoment.format('YYYY-MM-DD');

                // Add the task to the map for the given due date.
                if (!this.tasksByDate.has(dateKey)) {
                    this.tasksByDate.set(dateKey, []);
                }
                this.tasksByDate.get(dateKey).push(task);

                // Also update the reverse-lookup map for efficient updates.
                const filePath = task.file?.path || task.path;
                if (filePath && !this.fileToTaskDates.has(filePath)) {
                    this.fileToTaskDates.set(filePath, new Set());
                }
                if (filePath) {
                    this.fileToTaskDates.get(filePath).add(dateKey);
                }
            }
        }
    }


    /**
     * Scans the vault for ALL tasks (complete and incomplete) and populates this.allTasks.
     * This serves as the single source of truth for the tasks dashboard.
     */
    async buildAllTasksList() {

        this.allTasks = [];
        this.allTasks = await this.taskProvider.getTasks();
    }

    taskSourceIncludesTodoist() {
        const source = this.plugin.settings.taskSource || 'obsidian';
        return source === 'todoist' || source === 'both';
    }

    canCreateTodoistTasks() {
        const todoistPlugin = this.taskProvider?.getTodoistPlugin();
        const todoistService = todoistPlugin?.services?.todoist;
        const todoistModal = todoistPlugin?.services?.modals?.taskCreation;
        return this.taskSourceIncludesTodoist() && (!!todoistModal || !!todoistService?.actions?.createTask);
    }

    async addTodoistTaskFromTasksTab() {
        if (!this.canCreateTodoistTasks()) {
            new Notice('Enable Todoist Sync and select Todoist as a task source to add Todoist tasks here.');
            return;
        }

        const todoistPlugin = this.taskProvider?.getTodoistPlugin();
        if (typeof todoistPlugin?.services?.modals?.taskCreation === 'function') {
            todoistPlugin.services.modals.taskCreation({
                initialContent: '',
                fileContext: undefined,
                options: {}
            });
            this.refreshTasksWhenTodoistModalCloses();
            return;
        }

        new TodoistTaskModal(this.app, async ({ content, description, dueDate, deadlineDate, labels, priority }) => {
            try {
                await this.taskProvider.createTodoistTask(content, {
                    description,
                    dueDate,
                    deadlineDate,
                    labels,
                    priority
                });
                new Notice('Todoist task added.');
                this.lastTasksState = '';
                await this.populateTasks();
                if (this.dashboardViewMode === 'tasks') {
                    this.lastTasksDashboardState = '';
                }
            } catch (error) {
                console.error('Failed to add Todoist task.', error);
                new Notice('Failed to add Todoist task.');
            }
        }).open();
    }

    refreshTasksWhenTodoistModalCloses() {
        this.clearTodoistModalCloseWatcher();

        const modalSelector = '.task-creation-modal-root';
        let sawTodoistModal = false;
        let refreshStarted = false;

        const refreshAfterClose = async () => {
            if (refreshStarted) return;
            refreshStarted = true;
            this.clearTodoistModalCloseWatcher();

            try {
                await this.refreshTasksFromProviderWithoutClearing();
            } catch (error) {
                console.error('Failed to refresh tasks after Todoist modal closed.', error);
            }
        };

        const checkModalState = () => {
            const modalEl = document.querySelector(modalSelector);
            if (modalEl) {
                sawTodoistModal = true;
                return;
            }

            if (sawTodoistModal) {
                refreshAfterClose();
            }
        };

        this.todoistModalCloseObserver = new MutationObserver(checkModalState);
        this.todoistModalCloseObserver.observe(document.body, { childList: true, subtree: true });

        window.setTimeout(checkModalState, 0);

        this.todoistModalRefreshTimeout = window.setTimeout(() => {
            this.clearTodoistModalCloseWatcher();
        }, 2 * 60 * 1000);
    }

    clearTodoistModalCloseWatcher() {
        if (this.todoistModalCloseObserver) {
            this.todoistModalCloseObserver.disconnect();
            this.todoistModalCloseObserver = null;
        }
        if (this.todoistModalRefreshTimeout) {
            window.clearTimeout(this.todoistModalRefreshTimeout);
            this.todoistModalRefreshTimeout = null;
        }
    }

    async refreshTasksFromProviderWithoutClearing() {
        await this.buildAllTasksList();
        await this.buildTasksByDateMap();
        this.reconcileCurrentTaskGroups();
        if (this.dashboardViewMode === 'tasks') {
            this.lastTasksDashboardState = '';
        }
    }

    registerTodoistExternalTaskRefresh() {
        this.taskProvider?.subscribeTodoistChanges?.(() => {
            this.scheduleTodoistExternalTaskRefresh();
        });
    }

    scheduleTodoistExternalTaskRefresh() {
        if (this.todoistExternalRefreshTimer) {
            window.clearTimeout(this.todoistExternalRefreshTimer);
        }

        this.todoistExternalRefreshTimer = window.setTimeout(async () => {
            this.todoistExternalRefreshTimer = null;

            try {
                if (this.activeTab === 'tasks') {
                    await this.refreshTasksFromProviderWithoutClearing();
                } else {
                    await this.buildAllTasksList();
                    await this.buildTasksByDateMap();
                    if (this.dashboardViewMode === 'tasks') {
                        this.lastTasksDashboardState = '';
                    }
                }
            } catch (error) {
                console.error('Failed to refresh tasks after Todoist Sync update.', error);
            }
        }, 250);
    }

    startTodoistTaskAutoRefresh() {
        if (!this.taskSourceIncludesTodoist() || this.todoistTaskAutoRefreshInterval) return;

        this.todoistTaskAutoRefreshInterval = window.setInterval(async () => {
            if (this.activeTab !== 'tasks' || this.isTogglingTask) return;

            try {
                await this.refreshTasksFromProviderWithoutClearing();
            } catch (error) {
                console.error('Failed to auto-refresh Todoist tasks.', error);
            }
        }, 10000);
    }

    stopTodoistTaskAutoRefresh() {
        if (this.todoistTaskAutoRefreshInterval) {
            window.clearInterval(this.todoistTaskAutoRefreshInterval);
            this.todoistTaskAutoRefreshInterval = null;
        }
    }

    getScratchpadParts(fullContent) {
        // If the setting to hide frontmatter is OFF, return the entire content as the body.
        if (!this.plugin.settings.scratchpad?.hideFrontmatter) {
            return { frontmatter: '', body: fullContent };
        }

        // This regex finds a valid frontmatter block at the very start of the file.
        const frontmatterRegex = /^---\s*[\r\n][\s\S]+?[\r\n]\s*---/;
        const match = fullContent.match(frontmatterRegex);

        if (match) {
            const frontmatterBlock = match[0];
            const endOfBlock = fullContent.indexOf(frontmatterBlock) + frontmatterBlock.length;

            // Determine the start of the body by skipping exactly one newline after the block.
            let bodyStartIndex = endOfBlock;
            if (fullContent.substring(bodyStartIndex, bodyStartIndex + 2) === '\r\n') {
                bodyStartIndex += 2;
            } else if (fullContent.substring(bodyStartIndex, bodyStartIndex + 1) === '\n') {
                bodyStartIndex += 1;
            }

            // The frontmatter now correctly includes the separating newline(s).
            const frontmatter = fullContent.substring(0, bodyStartIndex);
            // The body is everything after that, with its leading whitespace intact.
            const body = fullContent.substring(bodyStartIndex);

            return { frontmatter, body };
        }

        // If no frontmatter is found, the entire content is the body.
        return { frontmatter: '', body: fullContent };
    }

    /**
     * Renders the content of the scratchpad, switching between an editor textarea
     * and a rendered Markdown preview based on the current view mode.
     */
    async renderScratchpadContent() {
        if (!this.scratchWrapperEl) return;

        // Preserve focus on the textarea across re-renders.
        const wasFocused = this.noteTextarea === document.activeElement;

        this.scratchWrapperEl.empty();

        // Create a container for action buttons (Preview, Add Task).
        const actionsContainer = this.scratchWrapperEl.createDiv({ cls: 'cpwn-scratchpad-actions-container' });
        this.scratchpadActionsContainer = actionsContainer; // Store reference

        // Only show the Preview/Edit toggle button if enabled in settings.
        if (this.plugin.settings.scratchpad?.showPreviewToggle) {
            this.scratchpadViewToggleBtn = actionsContainer.createEl('button', { cls: 'cpwn-scratchpad-action-btn' });
            this.scratchpadViewToggleBtn.addEventListener('click', () => this.toggleScratchpadView());
        }

        // Only show the Add Task button if enabled in settings.
        if (this.plugin.settings.scratchpad?.showAddTaskButton) {
            this.addTaskBtn = actionsContainer.createEl('button', { cls: 'cpwn-scratchpad-action-btn' });
            setIcon(this.addTaskBtn, 'plus');
            this.addTaskBtn.setAttribute('aria-label', 'Add new task');
            this.addTaskBtn.addEventListener('click', () => this.addNewTaskToScratchpad());
        }

        if (this.isScratchpadPreview && this.plugin.settings.scratchpad?.showPreviewToggle) {
            // --- CONFIGURE UI FOR PREVIEW MODE ---
            if (this.scratchpadViewToggleBtn) {
                setIcon(this.scratchpadViewToggleBtn, 'edit');
                this.scratchpadViewToggleBtn.setAttribute('aria-label', 'Edit mode');
            }

            if (this.addTaskBtn) {
                this.addTaskBtn.classList.add('cpwn-hidden');
            }

            // Disable search controls in preview mode.
            if (this.scratchpadSearchInputEl) this.scratchpadSearchInputEl.disabled = true;
            if (this.scratchpadSearchControlsEl) {
                Array.from(this.scratchpadSearchControlsEl.children).forEach(child => {
                    if (child.matches('button')) child.disabled = true;
                });
            }

            // Render the content as Markdown.
            this.scratchWrapperEl.addClass('markdown-preview-view');

            // Use the pre-processed body content for rendering
            const markdownContent = this.noteText;
            const file = this.app.vault.getAbstractFileByPath(this.plugin.settings.fixedNoteFile);

            if (file) {
                await MarkdownRenderer.render(this.app, markdownContent, this.scratchWrapperEl, file.path, this);
            }

        } else {
            // --- CONFIGURE UI FOR EDIT MODE ---
            if (this.scratchpadViewToggleBtn) {
                setIcon(this.scratchpadViewToggleBtn, 'eye');
                this.scratchpadViewToggleBtn.setAttribute('aria-label', 'Preview mode');
            }

            if (this.addTaskBtn) {
                this.addTaskBtn.classList.remove('cpwn-hidden')
            }

            // Enable search controls in edit mode.
            if (this.scratchpadSearchInputEl) this.scratchpadSearchInputEl.disabled = false;
            if (this.scratchpadSearchControlsEl) {
                Array.from(this.scratchpadSearchControlsEl.children).forEach(child => {
                    if (child.matches('button')) child.disabled = false;
                });
            }

            this.scratchWrapperEl.removeClass('markdown-preview-view');

            // The highlighter is a div that sits behind the textarea to show search matches.
            this.scratchHighlighterEl = this.scratchWrapperEl.createDiv({ cls: 'cpwn-scratch-base cpwn-scratch-highlighter' });
            this.noteTextarea = this.scratchWrapperEl.createEl('textarea', { cls: 'cpwn-scratch-base cpwn-scratch-content' });

            if (this.app.isMobile) {
                this.noteTextarea.addEventListener('focus', () => {
                    this.calendarWasCollapsedForEditing = true;
                    this.toggleCalendar(true); // Collapse calendar
                    this.noteTextarea.classList.add('is-editing-mobile');
                });

                this.noteTextarea.addEventListener('blur', (e) => {
                    // If focus moves to the collapse button, don't auto-expand the calendar
                    if (e.relatedTarget === this.collapseBtn) {
                        this.noteTextarea.classList.remove('is-editing-mobile');
                        return;
                    }

                    // Add a small delay before expanding calendar
                    window.setTimeout(() => {
                        // Only expand if focus hasn't returned to the textarea
                        if (document.activeElement !== this.noteTextarea && this.calendarWasCollapsedForEditing) {
                            this.calendarWasCollapsedForEditing = false;
                            this.toggleCalendar(false); // Expand calendar
                        }
                        this.noteTextarea.classList.remove('is-editing-mobile');
                    }, 100);
                });
            }


            this.noteTextarea.addEventListener('touchstart', () => {
                this.isActivelyEditing = true;
            }, { passive: true });

            this.noteTextarea.addEventListener('touchend', () => {
                window.clearTimeout(this.activeEditingTimeout);
                this.activeEditingTimeout = window.setTimeout(() => {
                    this.isActivelyEditing = false;
                }, 300);
            });

            // Set the textarea value from the pre-processed body content
            this.noteTextarea.value = this.noteText;
            this.noteTextarea.disabled = this.scratchpadPath !== this.plugin.settings.fixedNoteFile;
            if (this.noteTextarea.disabled) this.noteTextarea.placeholder = 'Waiting for scratchpad to load…';

            if (wasFocused) {
                this.noteTextarea.focus();
            }

            this.updateScratchpadHighlights();
            this.updateScratchpadSearchCount();

            const editor = this.noteTextarea;
            editor.addEventListener('input', () => {
                if (editor !== this.noteTextarea) return;
                this.queueScratchpadSave(editor.value);
                this.updateScratchpadSearchCount();
                this.updateScratchpadHighlights();
            });
            editor.addEventListener('blur', () => this.flushScratchpadSave());

            // Synchronize scroll position between textarea and highlighter.
            this.noteTextarea.addEventListener('scroll', () => {
                if (this.scratchHighlighterEl) {
                    this.scratchHighlighterEl.scrollTop = this.noteTextarea.scrollTop;
                    this.scratchHighlighterEl.scrollLeft = this.noteTextarea.scrollLeft;
                }
            });
        }
    }


    /**
     * Called when the view is first opened. It loads all initial data and registers
     * event listeners for file changes and auto-reloading.
     */
    async onOpen() {
        this.scratchpadClosed = false;
        // --- Load all initial data ---
        await this.buildCreatedNotesMap();
        await this.buildModifiedNotesMap();
        await this.buildAssetCreationMap();
        await this.buildAllCreatedNotesMap();

        await this.refreshIcsEvents();
        await this.buildWeeklyNotesCache();
        await this.buildHeatmapFileCache();


        // Poll for configured task provider availability (max 5 seconds, checks every 500ms)
        let pollAttempts = 0;
        const maxAttempts = 10; // 5 seconds total
        const pollInterval = 500; // ms
        this.lastKnownDate = new Date().toDateString();

        const pollForTasks = async () => {
            await this.buildAllTasksList();
            const tasks = this.allTasks || [];

            // CASE 1: Tasks API is available AND we have at least one task:
            // treat this as "ready" and build everything once.
            if (tasks.length > 0) {
                //console.log("[CPWN] Tasks ready with", tasks.length, "tasks");
                await this.buildTasksByDateMap();
                this.render();
                return; // Stop polling
            }

            // Otherwise, keep polling until either:
            //  - Tasks becomes non-empty, or
            //  - we hit the timeout
            pollAttempts++;

            if (pollAttempts < maxAttempts) {
                window.setTimeout(pollForTasks, pollInterval);
            } else {
                console.warn(
                    "[CPWN] Configured task provider not ready or has no tasks after startup timeout - rendering without tasks."
                );

                // Fallback: render with whatever we have (likely zero tasks).
                await this.buildTasksByDateMap();
                this.render();
            }
        };


        // Load the note before task polling can render an editable scratchpad.
        await this.reloadScratchpad(true);
        this.render();
        pollForTasks();

        this.registerDomEvent(document, 'visibilitychange', () => {
            if (document.hidden) this.flushScratchpadSave();
        });
        this.setupReorderMode();
        this.registerTodoistExternalTaskRefresh();
        this.registerDomEvent(document, 'keydown', this.handleKeyDown.bind(this));

        // --- Register events and timers ---
        const intervalMs = this.plugin.settings.autoReloadInterval || 5000;

        const scheduleScratchpadReload = () => {
            this.scratchpadReloadTimeout = window.setTimeout(async () => {
                const activeEl = document.activeElement;
                const isTyping = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

                // --- NEW: Mobile Keyboard Detection ---
                let isKeyboardOpen = false;
                if (this.app.isMobile && window.visualViewport) {
                    // Heuristic: If the visual viewport height is significantly smaller than
                    // the window height, it's very likely the on-screen keyboard is open.
                    isKeyboardOpen = window.visualViewport.height < window.innerHeight * 0.7;
                }

                try {
                    if (isTyping || isKeyboardOpen) {
                        return; // Pause refresh if typing or if mobile keyboard is open
                    }

                    await this.reloadScratchpad();
                } finally {
                    if (!this.scratchpadClosed) scheduleScratchpadReload();
                }
            }, intervalMs);
        };
        scheduleScratchpadReload();

        // This listener checks the date when the app window gets focus.
        // This solves a 'stale date highlight after a device sleep' issue.
        this.registerDomEvent(window, 'focus', async () => {
            const now = new Date();
            // Only proceed if the day has actually changed.
            if (!isSameDay(now, this.lastKnownToday)) {
                //console.log("Window focus detected: Day has changed. Refreshing calendar.");

                // Update our tracker to the new date.
                this.lastKnownToday = now;

                // Efficiently re-render just the calendar grid.
                this.renderCalendar();
                if (this.activeTab === "dashboard") {
                    await this.populateDashboard(true);
                }
            }
        });

        // Custom listener to rebuild dashboards
        this.registerEvent(
            this.app.workspace.on('cpwn-pm-dashboard-refresh', this.rebuildDashboards, this)
        );

        this.registerEvent(this.app.metadataCache.on('changed', async (file) => {

            // 1. Get the NEW cache
            const cache = this.app.metadataCache.getFileCache(file);
            const listItems = cache?.listItems || [];

            // 2. EXTRACT task data
            const currentTaskData = [];
            let hasTasks = false;
            for (const item of listItems) {
                if (item.task) {
                    hasTasks = true;
                    // We still store this for the 'previousData' map, but we WON'T use it to block updates
                    currentTaskData.push(item.position.start.line + item.task + item.parent);
                }
            }

            // 3. CRITICAL FIX: REMOVED THE "OPTIMIZATION" CHECK HERE
            // The old code compared signatures and returned early if they matched. 
            // That broke text updates because 'item.task' doesn't contain the text!

            // Always update if the file has (or had) tasks
            const previousData = this.lastTaskLines.get(file.path);
            if (hasTasks || (previousData && previousData.length > 0)) {

                this.lastTaskLines.set(file.path, currentTaskData);

                // Listen before the debounce so a fast Tasks cache update is not missed.
                const tasksReady = this.waitForTasksChangedOnce(1000);
                window.clearTimeout(this.tasksFallbackTimer);
                this.tasksFallbackTimer = window.setTimeout(async () => {
                    // This will now ALWAYS run when you edit a task line
                    const tasksChanged = await this.updateTasksForFile(file, tasksReady);

                    if (tasksChanged) {
                        this.renderCalendar();
                        this.updateAlertHeader();
                        this.refreshUI({ updateType: 'tasks', file, tasksAlreadyLoaded: true });

                        // FORCE the popup to refresh if it is currently open
                        if (this.popupEl && this.popupEl.style.display !== 'none') {
                            await this.refreshPopupContent();
                        }
                    }
                }, 200); // Reduced to 200ms for snappier response
            }

            // ========================================
            // HEATMAP TAG CHANGE LOGIC
            // v1.9.0 changes: We now check if the changed file affects heatmaps from the metadata change.
            // ========================================
            if (this.activeTab === 'dashboard' && this.dashboardViewMode === 'creation') {
                // Check custom heatmaps
                const affectsCustomHeatmap = await this.checkIfFileAffectsHeatmaps(file);

                // Check if tag heatmap is visible and file has tags
                const hasTagHeatmap = this.plugin.settings.tagHeatmapConfig?.tags?.length > 0;
                const fileHasTags = cache?.tags?.length > 0 || cache?.frontmatter?.tags;

                if (affectsCustomHeatmap || (hasTagHeatmap && fileHasTags)) {
                    window.clearTimeout(this.granularUpdateTimer);
                    this.granularUpdateTimer = window.setTimeout(() => {
                        this.refreshUI({ updateType: 'creation', file });
                    }, 500);
                }
            }

        }));

        this.debouncedMomentumUpdate = debounce(
            this.updateMomentumWidget.bind(this),
            1000,
            true
        );

        
        this.granularUpdateTimer = null;

        this.registerEvent(
            this.app.vault.on('modify', (file) => {
                if (this.activeTab !== 'dashboard') return;
                if (this.dashboardViewMode !== 'tasks') return;
                // Clear previous timer
                if (this.granularUpdateTimer) window.clearTimeout(this.granularUpdateTimer);

                // Debounce for 500ms to let typing pause and cache catch up
                this.granularUpdateTimer = window.setTimeout(() => {
                    this.refreshUI({ updateType: 'creation', file });
                }, 500);
            })
        );        
        
        // Handle file renames (Filename, File Path, and File Type filters)
        this.registerEvent(this.app.vault.on('rename', async (file, oldPath) => {
            if (!(file instanceof TFile)) return;

            if (this.activeTab !== 'dashboard' || this.dashboardViewMode !== 'creation') {
                return;
            }

            // Check both old and new paths
            const oldMatches = this.fileToHeatmapCache.get(oldPath) || new Set();
            const newMatches = await this.getMatchingHeatmapsForFile(file);

            // Update cache
            this.fileToHeatmapCache.delete(oldPath);
            if (newMatches.size > 0) {
                this.fileToHeatmapCache.set(file.path, newMatches);
            }

            // Refresh if matching state changed
            if (this.hasHeatmapMatchChanged(oldMatches, newMatches)) {
                window.clearTimeout(this.heatmapRefreshDebounceTimer);
                this.heatmapRefreshDebounceTimer = window.setTimeout(() => {
                    this.refreshUI({ updateType: 'creation', file });
                }, 200);
            }
        }))

        // Handles CREATING a new file
        this.registerEvent(this.app.vault.on("create", (file) => {
            if (!(file instanceof TFile)) return;
            this._addFileToAllCreatedMap(file);
            this.refreshUI({ updateType: 'creation' });
        }));

        // Handles DELETING a file
        this.registerEvent(this.app.vault.on("delete", async (file) => {
            if (!(file instanceof TFile)) return;

            // These calls update the data maps for calendar dots and other features.
            if (this.existingWeeklyNotes.has(file.path)) this.existingWeeklyNotes.delete(file.path);
            if (file.path.toLowerCase().endsWith('.md')) {
                this.removeFileFromMaps(file.path);
                // Also remove tasks from the deleted file
                const oldDateKeys = this.fileToTaskDates.get(file.path) || new Set();
                for (const dateKey of oldDateKeys) {
                    const tasks = this.tasksByDate.get(dateKey);
                    if (tasks) {
                        const remaining = tasks.filter(t => t.file.path !== file.path);
                        if (remaining.length > 0) this.tasksByDate.set(dateKey, remaining);
                        else this.tasksByDate.delete(dateKey);
                    }
                }
                this.fileToTaskDates.delete(file.path);
            } else {
                this.removeFileFromAssetMap(file.path);
            }

            if (this.fileToHeatmapCache.has(file.path)) {
                this.fileToHeatmapCache.delete(file.path);
            }

            // Update the dashboard's data source
            this._removeFileFromAllCreatedMap(file);

            // Trigger the correct UI refresh
            this.refreshUI({ updateType: 'creation', file: file });
        }));


        // Handles RENAMING a file
        this.registerEvent(this.app.vault.on("rename", async (file, oldPath) => {
            if (!(file instanceof TFile)) return;

            // These calls handle the remove/add logic other features.
            if (this.existingWeeklyNotes.has(oldPath)) this.existingWeeklyNotes.delete(oldPath);
            if (this.isWeeklyNote(file)) this.existingWeeklyNotes.add(file.path);

            if (file.path.toLowerCase().endsWith('.md')) {
                this.removeFileFromMaps(oldPath);
                this.addFileToMaps(file);
                // This correctly re-associates tasks with the new file path.
                await this.updateTasksForFile(file);
            } else {
                this.removeFileFromAssetMap(oldPath);
                this.addFileToAssetMap(file);
            }

            // Update the dashboard's data source ---
            const oldFilePlaceholder = { path: oldPath, stat: file.stat };
            this._removeFileFromAllCreatedMap(oldFilePlaceholder);
            this._addFileToAllCreatedMap(file);

            if (this.fileToHeatmapCache.has(oldPath)) {
                const matches = this.fileToHeatmapCache.get(oldPath);
                this.fileToHeatmapCache.delete(oldPath);
                this.fileToHeatmapCache.set(file.path, matches);
            }

            // Trigger the correct UI refresh
            this.refreshUI({ updateType: 'creation', file: file });
        }));

        // Add a global listener to blur inputs when tapping outside.
        // Uses 'mousedown' and the 'capture: true' phase for mobile reliability.
        this.registerDomEvent(this.containerEl, 'mousedown', (event) => {
            const activeEl = document.activeElement;
            const target = event.target;

            // Safely check if the clicked target is a valid HTML element.
            // If not, do nothing. This prevents the errors you saw before.
            if (!(target instanceof HTMLElement)) {
                return;
            }

            // Define the list of inputs this behavior applies to.
            const focusableInputs = [
                this.notesSearchInputEl,
                this.tasksSearchInputEl,
                this.assetsSearchInputEl,
                this.scratchpadSearchInputEl,
                this.noteTextarea
            ].filter(Boolean); // Removes any non-existent elements

            // Check if one of our inputs currently has focus.
            const isInputFocused = focusableInputs.includes(activeEl);

            // Check if the tap occurred on one of the inputs themselves.
            const clickedOnInput = focusableInputs.some(input => input.contains(target));

            // If an input is focused, but the tap was *outside* of it, blur the input.
            if (isInputFocused && !clickedOnInput) {
                // This re-uses the same helper function from the swipe fix.
                this.blurActiveInput();
            }
        }, true) // 'true' enables the capture phase, which is crucial for reliability.


        this.registerDomEvent(window, "focus", async () => {
            const now = new Date();
            if (!isSameDay(now, this.lastKnownToday)) {
                this.lastKnownToday = now;

                // SYNC MISSING DAYS (Weekends/Sleep time)
                const historyUpdated = await GoalDataAggregator.syncHistory(this.app, this.plugin.settings, this.allTasks);

                if (historyUpdated) {
                    await this.plugin.saveSettings();
                }

                this.renderCalendar();
                if (this.activeTab === 'dashboard') {
                    await this.populateDashboard(true); // Re-renders the chart with new data
                }
            }
        });


        this.registerDomEvent(this.containerEl, 'contextmenu', (event) => {
            const taskRow = event.target.closest('.cpwn-tasks-tab-row') ||
                event.target.closest('.cpwn-other-notes-popup-item');

            if (!taskRow) return;

            if (!taskRow.dataset.taskPath && !taskRow.getAttribute('data-task-path')) return;

            event.preventDefault();
            event.stopPropagation();

            // Use the imported classes directly
            const menu = new Menu();
            menu.addItem((item) => {
                item.setTitle("Copy direct link to task")
                    .setIcon("link")
                    .onClick(async () => {
                        const filePath = taskRow.dataset.taskPath || taskRow.getAttribute('data-task-path');
                        const lineNumber = parseInt(taskRow.dataset.lineNumber || taskRow.getAttribute('data-line-number'), 10);

                        if (!filePath || isNaN(lineNumber)) return;

                        const file = this.app.vault.getAbstractFileByPath(filePath);
                        if (!file) return;

                        // A. GET CLEAN TITLE (From Memory or Regex)
                        let cleanTaskText = "Task";

                        // Try to find the task in your loaded cache first for accuracy
                        const memoryTask = (this.allTasks || []).find(t => t.path === filePath && t.lineNumber === lineNumber);

                        if (memoryTask) {
                            cleanTaskText = memoryTask.description;
                            // Strip metadata: Remove priority, recurrence, dates (everything after these emojis)
                            // Splits string at the first occurrence of any of these chars and takes the first part
                            cleanTaskText = cleanTaskText.split(/[⏰🔁📅✅🛫⏳🔺⏫🔽🔼]/)[0].trim();
                        }

                        // B. READ FILE & HANDLE BLOCK ID
                        let content = await this.app.vault.read(file);
                        let lines = content.split('\n');
                        let taskLine = lines[lineNumber];
                        if (!taskLine) return; // Safety check

                        // Fallback: If memory lookup failed, regex the raw line
                        if (!memoryTask) {
                            const match = taskLine.match(/^\s*[-\*+]\s+\[.?\]\s+(.*?)(?:\s[⏰🔁📅✅🛫⏳🔺⏫🔽🔼]|$)/);
                            cleanTaskText = match ? match[1].trim() : "Task";
                        }

                        // Truncate if still too long
                        if (cleanTaskText.length > 60) {
                            cleanTaskText = cleanTaskText.substring(0, 60) + "...";
                        }

                        // Check/Create Block ID
                        const blockIdMatch = taskLine.match(/\s\^([a-zA-Z0-9-]+)$/);
                        let blockId;

                        if (blockIdMatch) {
                            blockId = blockIdMatch[1];
                        } else {
                            blockId = Math.random().toString(36).substring(2, 8);
                            lines[lineNumber] = `${taskLine.trimEnd()} ^${blockId}`;
                            await this.app.vault.modify(file, lines.join('\n'));
                        }

                        // C. GENERATE LINK
                        const baseLink = this.app.metadataCache.fileToLinktext(file, file.path);
                        const noteTitle = file.basename;

                        // Format: [[Path#^ID | Clean Task Text - Note Title]]
                        const aliasedLink = `[[${baseLink}#^${blockId}|${cleanTaskText} - ${noteTitle}]]`;

                        await navigator.clipboard.writeText(aliasedLink);
                        new Notice(`Link copied: ${cleanTaskText}`);
                    });
            });

            menu.addItem((item) => {
                item.setTitle("Copy link to note")
                    .setIcon("link")
                    .onClick(async () => {
                        const filePath = taskRow.dataset.taskPath || taskRow.getAttribute('data-task-path');
                        if (!filePath) return;

                        const file = this.app.vault.getAbstractFileByPath(filePath);
                        if (file) {
                            const link = this.app.metadataCache.fileToLinktext(file, file.path);
                            await navigator.clipboard.writeText(`[[${link}]]`);

                            // Use the imported Notice class directly
                            new Notice("Note link copied!");
                        }
                    });
            });

            menu.showAtMouseEvent(event);
        }, { capture: true });


        this.app.workspace.onLayoutReady(() => {
            const statusBar = document.querySelector('.status-bar');
            if (statusBar && !Platform.isMobile) {
                this.statusBarObserver = new ResizeObserver(() => {
                    this.updateDynamicPadding();
                });

                this.statusBarObserver.observe(statusBar);
                this.updateDynamicPadding(); // Run once on initial load
            }
        })
        this.scheduleDailyRefresh();

        this.startAlertChecker();
    }


    startAlertChecker() {
        // 1. Check immediately
        this.updateAlertHeader();

        // 2. Calculate delay until the next full minute
        const now = new Date();
        const delay = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 10; // +10ms buffer

        // 3. Schedule the FIRST check to start exactly at the next minute
        this.alertTimeout = window.setTimeout(() => {
            const scheduleNextAlertCheck = () => {
                this.updateAlertHeader();
                this.alertTimeout = window.setTimeout(scheduleNextAlertCheck, 60000);
            };

            scheduleNextAlertCheck();
        }, delay);
    }

    /**
     * Forces a full rebuild of all data maps and a complete re-render of the view.
     * Useful after major setting changes.
     */
    async rebuildAndRender() {
        // --- Existing data map rebuilds ---
        await this.buildCreatedNotesMap();
        await this.buildModifiedNotesMap();
        await this.buildAssetCreationMap();
        await this.buildAllCreatedNotesMap();
        await this.buildTasksByDateMap();
        await this.buildAllTasksList();
        await this.refreshIcsEvents();
        await this.buildWeeklyNotesCache();
        await this.buildHeatmapFileCache();

        await this.flushScratchpadSave();
        await this.reloadScratchpad(true);

        // Now, trigger the main render function, which will use the updated content
        this.render();
    }

    // Rebuilds the dashboard content based on the current view mode.
    async rebuildDashboards() {
        if (!this.dashboardContentEl) return;
        this.debouncedRebuildDashboards();
    }

    /**
     * Performs a more targeted UI refresh based on which file was changed,
     * avoiding a full re-render when possible.
     * @param {TFile} file The file that was changed.
     */
    async refreshUI(options = {}) {
        const { file } = options;

        // 1. Calendar Refresh
        this.debouncedCalendarRefresh();

        // 2. Dashboard Refresh
        if (this.activeTab === 'dashboard') {

            // A. Always reload tasks on md change
            if (file && file.extension === 'md' && !options.tasksAlreadyLoaded) {
                await this.buildAllTasksList();
            }

            // B. Update Goals (Granular)
            const goals = this.plugin.settings.goals || [];
            for (const g of goals) {
                if (g.id) await this.updateGoalWidget(g.id);
            }

            if (this.updateDailySummary) this.updateDailySummary();
            if (this.debouncedMomentumUpdate) this.debouncedMomentumUpdate();

            // C. Update Task Dashboard Widgets (Granular)
            if (this.dashboardViewMode === 'tasks') {
                // 1. Core Lists
                const coreWidgets = ['today', 'tomorrow', 'overdue', 'next7days', 'noDue', 'unscheduled'];
                for (const key of coreWidgets) await this.updateTaskWidget(key);

                // 2. Heatmaps (Safe to call, they check if container exists)
                await this.updateTaskWidget('combinedTaskHeatmap');
                await this.updateTaskWidget('upcomingoverdue');
                await this.updateTaskWidget('taskcompletionheatmap');
                await this.updateTaskWidget('taskstatusoverview');
                await this.updateTaskWidget('taskScorecard');
                await this.updateTaskWidget('opentaskprogressbar');
                await this.updateTaskWidget('opentaskprogressbarsegments');
                await this.updateTaskWidget('taskStatistics');
                await this.updateMomentumWidget();

                // 3. Custom Widgets
                const customWidgets = this.plugin.settings.tasksStatsWidgets || [];
                for (const w of customWidgets) {
                    await this.updateTaskWidget(w.widgetKey);
                }
            } else if (options.updateType === 'creation' && this.dashboardViewMode === 'creation') {
                // This triggers the method we modified in the previous step
                this.debouncedRebuildDashboards(file);
            }
        }

        // 3. Other Tabs
        switch (this.activeTab) {
            case 'scratch':
                if (file?.path === this.plugin.settings.fixedNoteFile) {
                    await this.reloadScratchpad();
                }
                break;
            case 'notes':
                this.debouncedPopulateNotes();
                break;
            case 'tasks':
                if (options.tasksAlreadyLoaded) this.reconcileCurrentTaskGroups();
                else this.debouncedPopulateTasks();
                break;
            case 'assets':
                this.isUnusedAssetCacheValid = false;
                this.populateAssets();
                break;
        }
    }

    async updateTaskWidget(widgetKey) {
        // 1. Find the widget in the DOM
        const container = this.dashboardContentEl.querySelector(`#cpwn-widget-${widgetKey}`);
        if (!container) return;

        // Initialize a cache map if it doesn't exist yet
        if (!this.widgetSignatures) this.widgetSignatures = new Map();

        // 2. Recalculate Data (needed to check if changes occurred)
        const metrics = await this.calculateTaskMetrics();
        if (!metrics) return;

        switch (widgetKey) {
            // --- CORE LISTS (Today, Tomorrow, etc.) ---

            case 'today':
                this.renderTaskSummaryWidget(null, "Today", metrics.today.incomplete, metrics.today.completed, metrics.today.overdue, metrics.today.inProgress, [], 'today', container);
                break;
            case 'tomorrow':
                this.renderTaskSummaryWidget(null, "Tomorrow", metrics.tomorrow.incomplete, [], [], metrics.tomorrow.inProgress, [], 'tomorrow', container);
                break;
            case 'next7days':
                this.renderTaskSummaryWidget(null, "Next 7 days", metrics.next7days.incomplete, [], [], metrics.next7days.inProgress, [], 'next7days', container);
                break;
            case 'futureNoDue':
                this.renderTaskSummaryWidget(null, "Future / No due", metrics.noDue.incomplete, [], [], metrics.noDue.inProgress, [], 'futureNoDue', container);
                break;

            case 'taskstatusoverview': {
                const overviewMetrics = await this.getTaskMetrics();
                // Pass null as parent because we are updating the existing 'container'
                this.renderTaskStatusWidget(null, overviewMetrics, 'taskstatusoverview', container);
                break;
            }
            case 'taskScorecard': {
                const scorecardMetrics = await this.getTaskMetrics(); // Using your overview-style aggregator

                // Render into the existing container found by querySelector
                this.renderTaskScorecardWidget(null, scorecardMetrics, 'taskScorecard', container);
                break;
            }
            case 'opentaskprogressbar': {
                const prgressBarMetrics = await this.getTaskMetrics(); // Using your overview-style aggregator
                this.renderOpenTaskProgressBarWidget(null, prgressBarMetrics, 'opentaskprogressbar', container);
                break;
            }
            case 'opentaskprogressbarsegments': {
                const prgressBarSegmentMetrics = await this.getTaskMetrics(); // Using your overview-style aggregator
                this.renderOpenTaskProgressBarSegmentsWidget(null, prgressBarSegmentMetrics, 'opentaskprogressbarsegments', container);
                break;
            }

            case 'taskStatistics': {
                // 1. Calculate values for signature
                const onTime = this.getOnTimeRate('30d');
                const overdueDays = this.getLongestOverdueDays();
                const drift = this.getPriorityDrift();
                const cycle = this.getAvgCycleTime();
                const abandon = this.getAbandonmentRate();
                const velocity = this.getWeeklyVelocity();

                const statsSig = `${onTime}|${overdueDays}|${drift}|${cycle}|${abandon}|${velocity}`;

                if (this.widgetSignatures.get(widgetKey) === statsSig) return;
                this.widgetSignatures.set(widgetKey, statsSig);

                // 2. FIND EXISTING CONTAINER specifically for this widget
                // 'container' passed to updateTaskWidget is usually the dashboard grid
                let statsContainer = container.querySelector(`#cpwn-widget-${widgetKey}`);

                // 3. Render
                // Pass the specific container if found, or the parent grid if not (render function handles creation)
                this.renderTaskStatistics(statsContainer || container, widgetKey);

                //console.log("Updated Task Statistics Widget");
                break;

            }

            // --- HEATMAP 1: Upcoming/Overdue ---
            case 'upcomingoverdue': {
                // 1. Calculate Data
                const now = moment();
                const upcomingMap = new Map();
                const overdueMap = new Map();

                for (const task of this.allTasks) {
                    const statusType = task.status?.type || '';
                    if (statusType === 'DONE' || statusType === 'CANCELLED' || !task.due?.moment) continue;

                    const dateKey = task.due.moment.format('YYYY-MM-DD');

                    if (task.due.moment.isBefore(now, 'day')) {
                        if (!overdueMap.has(dateKey)) overdueMap.set(dateKey, []);
                        overdueMap.get(dateKey).push(task);
                    } else {
                        if (!upcomingMap.has(dateKey)) upcomingMap.set(dateKey, []);
                        upcomingMap.get(dateKey).push(task);
                    }
                }

                // 2. Change Detection (Signature Check)
                const sigParts = [];
                const getTaskSig = (t) => `${t.path}|${t.description}|${t.status?.type}`;

                // Combine keys to check everything
                const allDates = new Set([...upcomingMap.keys(), ...overdueMap.keys()]);
                const sortedDates = Array.from(allDates).sort();

                for (const date of sortedDates) {
                    const oTasks = overdueMap.get(date) || [];
                    const uTasks = upcomingMap.get(date) || [];
                    // Signature includes Date, Counts, and specific task details
                    const dateSig = `D:${date}_O:${oTasks.length}_U:${uTasks.length}_` +
                        oTasks.map(getTaskSig).join('') +
                        uTasks.map(getTaskSig).join('');
                    sigParts.push(dateSig);
                }
                const newSignature = sigParts.join('||');

                // If nothing changed, STOP.
                if (this.widgetSignatures && this.widgetSignatures.get(widgetKey) === newSignature) {
                    return;
                }

                // Update cache
                if (!this.widgetSignatures) this.widgetSignatures = new Map();
                this.widgetSignatures.set(widgetKey, newSignature);

                // 3. Render (WITHOUT clearing container)
                //console.log("Updating Upcoming & Overdue Tasks Heatmap");

                const totalDataMap = new Map(upcomingMap);
                for (const [key, tasks] of overdueMap.entries()) {
                    totalDataMap.set(key, [...(totalDataMap.get(key) || []), ...tasks]);
                }

                const upcomingGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOpen);
                const overdueGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOverdue);
                const futureEndDate = moment().add(12, 'months').endOf('month');

                await this.populateSingleHeatmapWidget(
                    container, // We pass the full container; populateSingleHeatmapWidget checks if grid exists
                    "Upcoming & overdue tasks",
                    totalDataMap,
                    upcomingGradient,
                    {
                        endDate: futureEndDate,
                        upcomingMap: upcomingMap,
                        overdueMap: overdueMap,
                        overdueGradient: overdueGradient
                    },
                    'upcomingoverdue'
                );
                break;
            }

            // --- HEATMAP 2: Completion ---
            case 'taskcompletionheatmap': {
                // 1. Calculate Data
                const completionMap = new Map();
                this.allTasks.forEach(task => {
                    const isDone = task.status === 'x' || task.status?.type === 'DONE';
                    const doneMoment = task.done?.moment || (task.completionDate ? moment(task.completionDate) : null);
                    if (isDone && doneMoment) {
                        const dateKey = doneMoment.format('YYYY-MM-DD');
                        if (!completionMap.has(dateKey)) completionMap.set(dateKey, []);
                        completionMap.get(dateKey).push(task);
                    }
                });

                // 2. Change Detection (Signature Check)
                const sigParts = [];
                const sortedDates = Array.from(completionMap.keys()).sort();

                for (const date of sortedDates) {
                    const tasks = completionMap.get(date);
                    // Signature includes Date, Count, and Task Paths (to detect if a task was deleted/moved)
                    sigParts.push(`${date}:${tasks.length}:` + tasks.map(t => t.path + t.description).join(''));
                }
                const newSignature = sigParts.join('||');

                // If nothing changed, STOP.
                if (this.widgetSignatures && this.widgetSignatures.get(widgetKey) === newSignature) {
                    return;
                }

                // Update cache
                if (!this.widgetSignatures) this.widgetSignatures = new Map();
                this.widgetSignatures.set(widgetKey, newSignature);

                // 3. Render (WITHOUT clearing container)
                //console.log("Updating Task Completion Heatmap");

                const gradient = this.createColorGradient(this.plugin.settings.taskStatusColorCompleted);

                await this.populateSingleHeatmapWidget(
                    container,
                    "Task completion activity",
                    completionMap,
                    gradient,
                    { completionMap },
                    'taskcompletionheatmap'
                );
                break;
            }

            // --- HEATMAP 3: Combined (Completion + Upcoming/Overdue) ---
            case 'combinedTaskHeatmap': {
                // 1. Calculate Data
                const now = moment().startOf('day');
                const completionMap = new Map();
                const upcomingMap = new Map();
                const overdueMap = new Map();
                const totalDataMap = new Map();

                this.allTasks.forEach(task => {
                    // A. Check Completion (Past)
                    const isDone = task.status === 'x' || task.status?.type === 'DONE';
                    // Use done date or completion date
                    const doneMoment = task.done?.moment || (task.completionDate ? moment(task.completionDate) : null);

                    if (isDone && doneMoment) {
                        const dateKey = doneMoment.format('YYYY-MM-DD');
                        if (!completionMap.has(dateKey)) completionMap.set(dateKey, []);
                        completionMap.get(dateKey).push(task);

                        // Add to total map for the renderer count
                        if (!totalDataMap.has(dateKey)) totalDataMap.set(dateKey, []);
                        totalDataMap.get(dateKey).push(task);
                    }

                    // B. Check Upcoming/Overdue (Future/Current)
                    // Only check if NOT done
                    if (!isDone && task.due?.moment) {
                        const dateKey = task.due.moment.format('YYYY-MM-DD');

                        // Add to total map
                        if (!totalDataMap.has(dateKey)) totalDataMap.set(dateKey, []);
                        totalDataMap.get(dateKey).push(task);

                        if (task.due.moment.isBefore(now, 'day')) {
                            if (!overdueMap.has(dateKey)) overdueMap.set(dateKey, []);
                            overdueMap.get(dateKey).push(task);
                        } else {
                            if (!upcomingMap.has(dateKey)) upcomingMap.set(dateKey, []);
                            upcomingMap.get(dateKey).push(task);
                        }
                    }
                });

                // 2. Change Detection (Signature Check)
                const sigParts = [];
                const getTaskSig = (t) => `${t.path}|${t.line}|${t.status?.type}`;

                // Sort all known dates
                const allDates = Array.from(totalDataMap.keys()).sort();

                for (const date of allDates) {
                    const cTasks = completionMap.get(date) || [];
                    const oTasks = overdueMap.get(date) || [];
                    const uTasks = upcomingMap.get(date) || [];

                    if (cTasks.length === 0 && oTasks.length === 0 && uTasks.length === 0) continue;

                    // Composite signature
                    sigParts.push(`D:${date}_C:${cTasks.length}_O:${oTasks.length}_U:${uTasks.length}_` +
                        cTasks.map(getTaskSig).join('') +
                        oTasks.map(getTaskSig).join('') +
                        uTasks.map(getTaskSig).join('')
                    );
                }
                const newSignature = sigParts.join('||');

                if (this.widgetSignatures && this.widgetSignatures.get(widgetKey) === newSignature) {
                    return;
                }

                if (!this.widgetSignatures) this.widgetSignatures = new Map();
                this.widgetSignatures.set(widgetKey, newSignature);

                // 3. Render
                // Define Gradients
                const completionGradient = this.createColorGradient(this.plugin.settings.taskStatusColorCompleted);
                const upcomingGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOpen);
                const overdueGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOverdue);

                // Define Range: -11 months to +12 months
                const startDate = moment().subtract(11, 'months').startOf('month');
                const endDate = moment().add(12, 'months').endOf('month');

                await this.populateSingleHeatmapWidget(
                    container,
                    "Combined Activity", // Or "Task Momentum", "Full Overview"
                    totalDataMap, // Used for cell counts/popups logic
                    completionGradient, // Default color source (past)
                    {
                        startDate: startDate,
                        endDate: endDate,
                        // Pass specific maps for your visual refresh logic to distinguish colors
                        completionMap: completionMap,
                        upcomingMap: upcomingMap,
                        overdueMap: overdueMap,
                        // Pass gradients
                        completionGradient: completionGradient,
                        upcomingGradient: upcomingGradient,
                        overdueGradient: overdueGradient
                    },
                    'combinedTaskHeatmap'
                );
                break;
            }


            // --- CUSTOM WIDGETS ---
            default: {
                const customConfig = (this.plugin.settings.tasksStatsWidgets || []).find(w => w.widgetKey === widgetKey);
                if (customConfig) {
                    // Note: Optimizing custom widgets is harder without knowing their logic, 
                    // but you could add a similar check if they rely on standard metrics.
                    container.empty();
                    await this._renderIndividualWidget(container, customConfig, this.allTasks);
                }
                break;
            }
        }
    }

    getWidgetDisplayConfig(widgetKey, defaultTitle) {
        const overrides = this.plugin.settings.widgetOverrides?.[widgetKey] || {};

        // 1. Title Text
        const title = overrides.customTitle ? overrides.customTitle : defaultTitle;

        // 2. Title Visibility
        let showTitle = true; // Default fallback
        if (overrides.showTitle === 'show') showTitle = true;
        else if (overrides.showTitle === 'hide') showTitle = false;
        else {
            // Use Global Settings
            showTitle = this.plugin.settings.showTaskWidgetTitles ?? true;
        }

        // 3. Chevron Visibility
        let showChevron = true; // Default fallback
        if (overrides.showChevron === 'show') showChevron = true;
        else if (overrides.showChevron === 'hide') showChevron = false;
        else {
            // Use Global Settings
            showChevron = this.plugin.settings.showTaskWidgetChevrons ?? true;
        }

        return { title, showTitle, showChevron };
    }

    renderTaskStatistics(container, widgetKey) {
        // 1. Setup Container (Standard Logic)
        let widgetContainer;
        if (container.classList.contains('cpwn-pm-dashboard-grid')) {
            widgetContainer = container.querySelector(`#cpwn-widget-${widgetKey}`);
            if (!widgetContainer) {
                widgetContainer = container.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium' });
                widgetContainer.id = `cpwn-widget-${widgetKey}`;
                widgetContainer.dataset.widgetKey = widgetKey;
            }
        } else {
            widgetContainer = container;
        }
        widgetContainer.empty();

        // 2. Settings & Header
        const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, 'Task statistics');

        const isCollapsed = this.plugin.settings.collapsedWidgets?.[widgetKey] || false;

        if (isCollapsed) widgetContainer.addClass('collapsed');

        const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });

        let toggleIcon;
        if (showChevron) {
            toggleIcon = header.createDiv({ cls: 'cpwn-widget-toggle-icon' });
            setIcon(toggleIcon, isCollapsed ? 'chevron-right' : 'chevron-down');
        }
        if (showTitle) {
            header.createEl('h3', { text: title });
        }

        // 3. Content Wrapper
        const contentWrapper = widgetContainer.createDiv({ cls: 'cpwn-widget-content' });
        if (isCollapsed) contentWrapper.style.display = 'none';

        // 4. Grid Container
        const grid = contentWrapper.createDiv({ cls: 'cpwn-kpi-grid' });

        // 5. Data Calculation
        const onTime = this.getOnTimeRate('30d');
        const overdueDays = this.getLongestOverdueDays();
        const drift = this.getPriorityDrift();
        const cycle = this.getAvgCycleTime();
        const abandon = this.getAbandonmentRate();
        const velocity = this.getWeeklyVelocity();

        // 6. Metrics Definition with Semantics
        // 'trendDir': 'up' | 'down' | 'neutral'
        // 'status': 'good' | 'bad' | 'neutral'


        const kpis = [
            {
                label: "On-time rate",
                value: `${onTime}%`,
                icon: "check-circle",
                status: onTime > 90 ? "good" : "neutral",
                tooltip: "Percentage of tasks completed on or before their due date (last 30 days)"
            },
            {
                label: "Longest overdue",
                value: `${overdueDays}d`,
                icon: "alert-circle",
                status: overdueDays > 7 ? "bad" : "good",
                tooltip: "Number of days since the earliest overdue task's due date"
            },
            {
                label: "High-priority drift",
                value: `${drift}%`,
                icon: "trending-down",
                status: drift < 5 ? "good" : "bad",
                tooltip: "Percentage of High Priority tasks that are currently overdue"
            },
            {
                label: "Avg cycle time",
                value: `${cycle}d`,
                icon: "clock",
                status: "neutral",
                tooltip: "Average number of days between task creation and completion"
            },
            {
                label: "Abandon rate",
                value: `${abandon}%`,
                icon: "x-circle",
                status: abandon < 5 ? "good" : "bad",
                tooltip: "Percentage of cancelled tasks vs. total completed/cancelled (last 30 days)"
            },
            {
                label: "Weekly velocity",
                value: velocity,
                icon: "zap",
                status: "neutral",
                tooltip: "Total number of tasks completed this week"
            }
        ];

        // 7. Render Cards
        kpis.forEach(kpi => {
            const card = grid.createDiv({ cls: 'cpwn-kpi-card' });

            // Add semantic status class
            card.addClass(`status-${kpi.status}`);

            // ADD TOOLTIP via aria-label
            card.setAttribute('aria-label', kpi.tooltip);

            // Label (Top)
            card.createDiv({ cls: 'kpi-label', text: kpi.label });

            // Value Row (Middle)
            const valueRow = card.createDiv({ cls: 'kpi-value-row' });

            // Icon
            const iconSpan = valueRow.createSpan({ cls: 'kpi-icon' });
            setIcon(iconSpan, kpi.icon);

            // Value
            valueRow.createSpan({ cls: 'kpi-value', text: kpi.value });
        });


        // 8. Collapse Handler
        header.addEventListener('click', async (e) => {
            e.stopPropagation();
            const currentlyCollapsed = widgetContainer.classList.toggle('collapsed');
            contentWrapper.style.display = currentlyCollapsed ? 'none' : '';
            if (toggleIcon) {
                toggleIcon.empty();
                setIcon(toggleIcon, currentlyCollapsed ? 'chevron-right' : 'chevron-down');
            }
            if (!this.plugin.settings.collapsedWidgets) this.plugin.settings.collapsedWidgets = {};
            this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
            await this.plugin.saveSettings();
        });
    }



    // --- Statistics Helper Methods ---
    getOnTimeRate(period) {
        const now = moment();
        const cutoff = now.clone().subtract(30, 'days');

        const completedRecent = this.allTasks.filter(t =>
            t.status.type === 'DONE' &&
            t.done?.moment &&
            t.done.moment.isAfter(cutoff)
        );

        if (completedRecent.length === 0) return 0;

        const onTimeCount = completedRecent.filter(t => {
            // If no due date, count as on time
            if (!t.due?.moment) return true;
            return t.done.moment.isSameOrBefore(t.due.moment, 'day');
        }).length;

        return Math.round((onTimeCount / completedRecent.length) * 100);
    }

    getLongestOverdueDays() {
        const now = moment();
        const overdueTasks = this.allTasks.filter(t =>
            t.status.type !== 'DONE' &&
            t.status.type !== 'CANCELLED' &&
            t.due?.moment &&
            t.due.moment.isBefore(now, 'day')
        );

        if (overdueTasks.length === 0) return 0;

        // Find earliest due date
        const earliest = moment.min(overdueTasks.map(t => t.due.moment));
        return now.diff(earliest, 'days');
    }

    getPriorityDrift() {
        // Drift: % of High Priority tasks that are overdue
        // Priority 1 is typically High in Obsidian Tasks
        const highPrioTasks = this.allTasks.filter(t =>
            t.priority === 1 &&
            t.status.type !== 'DONE' &&
            t.status.type !== 'CANCELLED'
        );

        if (highPrioTasks.length === 0) return 0;

        const overdueHighPrio = highPrioTasks.filter(t =>
            t.due?.moment && t.due.moment.isBefore(moment(), 'day')
        );

        return Math.round((overdueHighPrio.length / highPrioTasks.length) * 100);
    }

    getAvgCycleTime() {
        // Cycle time: Days between Created and Done
        const completed = this.allTasks.filter(t =>
            t.status.type === 'DONE' &&
            t.done?.moment &&
            t.created?.moment
        );

        if (completed.length === 0) return 0;

        const totalDays = completed.reduce((acc, t) => {
            return acc + t.done.moment.diff(t.created.moment, 'days');
        }, 0);

        return Math.round(totalDays / completed.length);
    }

    getAbandonmentRate() {
        // Cancelled / (Completed + Cancelled) in last 30 days
        const now = moment();
        const cutoff = now.clone().subtract(30, 'days');

        const relevantTasks = this.allTasks.filter(t =>
            (t.status.type === 'DONE' && t.done?.moment?.isAfter(cutoff)) ||
            (t.status.type === 'CANCELLED') // Cancelled often implies "gave up" recently, relies on user cleanup
        );

        if (relevantTasks.length === 0) return 0;

        const cancelledCount = relevantTasks.filter(t => t.status.type === 'CANCELLED').length;
        return Math.round((cancelledCount / relevantTasks.length) * 100);
    }

    getWeeklyVelocity() {
        const now = moment();
        const startOfWeek = now.clone().startOf('isoWeek');

        return this.allTasks.filter(t =>
            t.status.type === 'DONE' &&
            t.done?.moment &&
            t.done.moment.isSameOrAfter(startOfWeek)
        ).length.toString();
    }



    async calculateTaskMetrics() {
        if (!this.allTasks) return null;


        const now = moment();
        const startOfToday = now.clone().startOf('day');
        const endOfToday = now.clone().endOf('day');
        const startOfTomorrow = now.clone().add(1, 'day').startOf('day');
        const endOfTomorrow = now.clone().add(1, 'day').endOf('day');
        const startOfNext7Days = now.clone().add(2, 'day').startOf('day');
        const endOfNext7Days = now.clone().add(8, 'day').endOf('day');

        const metrics = {
            today: { incomplete: [], completed: [], overdue: [], inProgress: [] },
            tomorrow: { incomplete: [], inProgress: [] },
            next7days: { incomplete: [], inProgress: [] },
            future: { incomplete: [], inProgress: [] },
            noDue: { incomplete: [], inProgress: [] }
        };

        // 1. Correctly process the official Task objects into metric buckets
        for (const task of this.allTasks) {
            const statusType = task.status?.type || '';
            const isCompleted = statusType === 'DONE';
            const isInProgress = statusType === 'IN_PROGRESS';
            const dueDate = task.due?.moment;
            const completionDate = task.done?.moment;

            if (isCompleted) {
                if (this.plugin.settings.showCompletedTasksToday && completionDate && completionDate.isBetween(startOfToday, endOfToday, null, '[]')) {
                    metrics.today.completed.push(task);
                }
            } else if (dueDate) {
                if (dueDate.isBefore(startOfToday, 'day')) {
                    metrics.today.overdue.push(task);
                } else if (dueDate.isBetween(startOfToday, endOfToday, null, '[]')) {
                    (isInProgress ? metrics.today.inProgress : metrics.today.incomplete).push(task);
                } else if (dueDate.isBetween(startOfTomorrow, endOfTomorrow, null, '[]')) {
                    (isInProgress ? metrics.tomorrow.inProgress : metrics.tomorrow.incomplete).push(task);
                } else if (dueDate.isBetween(startOfNext7Days, endOfNext7Days, null, '[]')) {
                    (isInProgress ? metrics.next7days.inProgress : metrics.next7days.incomplete).push(task);
                } else if (dueDate.isAfter(endOfNext7Days, 'day')) {
                    (isInProgress ? metrics.future.inProgress : metrics.future.incomplete).push(task);
                }
            } else {
                (isInProgress ? metrics.noDue.inProgress : metrics.noDue.incomplete).push(task);
            }
        }
        return metrics;
    }


    async updateTasksForFile(file, tasksReady = null) {
        if (!file || !(file instanceof TFile) || !file.path.toLowerCase().endsWith('.md')) {
            return false;
        }

        // FIX: Wait for Obsidian Tasks to finish processing the file change
        // This ensures getTasks() returns the NEW description
        await (tasksReady || this.waitForTasksChangedOnce(1000));

        await this.buildAllTasksList();

        // Rebuild the map used by the calendar grid.
        await this.buildTasksByDateMap();

        return true;
    }



    /**
     * Updates the highlighter div with <mark> tags to show search term matches.
     */
    updateScratchpadHighlights() {
        if (!this.scratchHighlighterEl || !this.noteTextarea) return;

        const text = this.noteTextarea.value;
        const term = this.scratchpadSearchTerm;

        // 1. Clear the existing content.
        this.scratchHighlighterEl.empty();

        if (!term) {
            return;
        }

        // 2. Escape special regex characters in the user's search term
        const escapedTerm = term.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&');

        // 3. Create a Regex with a capturing group (parentheses)
        // This ensures .split() includes the separators (the matches) in the result array
        const regex = new RegExp(`(${escapedTerm})`, 'gi');

        // 4. Generate the 'parts' array
        // Example: "test run".split(/(test)/i) -> ["", "test", " run"]
        const parts = text.split(regex);

        // 5. Build the DOM nodes safely
        parts.forEach((part, index) => {
            // Odd indices are matches (captured groups), Even indices are normal text
            if (index % 2 === 1) {
                this.scratchHighlighterEl.createEl("mark", { text: part });
            } else if (part.length > 0) {
                this.scratchHighlighterEl.createSpan({ text: part });
            }
        });
    }


    /**
     * Counts and displays the number of search matches in the scratchpad.
     */
    updateScratchpadSearchCount() {
        if (!this.scratchpadSearchCountEl || !this.noteTextarea) return;

        const term = this.scratchpadSearchTerm;
        const text = this.noteTextarea.value;
        let matchCount = 0;

        if (term) {
            const escapedTerm = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(escapedTerm, 'gi');
            matchCount = (text.match(regex) || []).length;
        }

        this.scratchpadSearchCountEl.setText(`(${matchCount})`);
    }

    /**
     * Checks if a file path should be ignored based on user settings.
     * @param {string} filePath The path of the file to check.
     * @param {string} settingKey The key for the ignore list in the plugin settings.
     * @returns {boolean} True if the path should be ignored.
     */
    isPathIgnored(filePath, settingKey = 'otherNoteIgnoreFolders') {
        // Normalize folder paths to end with a slash for consistent matching.
        const ignoreFolders = (this.plugin.settings[settingKey] || []).map(f => f.toLowerCase().endsWith('/') ? f.toLowerCase() : f.toLowerCase() + '/');
        const dailyNoteFolder = this.plugin.settings.dailyNotesFolder;
        const filePathLower = filePath.toLowerCase();

        // Always ignore files inside the daily notes folder for "other note" calculations.
        if (dailyNoteFolder && filePathLower.startsWith(dailyNoteFolder.toLowerCase() + "/")) {
            return true;
        }
        return ignoreFolders.some(folder => folder && filePathLower.startsWith(folder));
    }

    /**
     * Adds a file to the createdNotesMap and modifiedNotesMap.
     * @param {TFile} file The file to add.
     */
    addFileToMaps(file) {
        if (this.isPathIgnored(file.path)) return;

        // Add to createdNotesMap.
        const cdate = new Date(file.stat.ctime);
        const cdateKey = moment(cdate).format("YYYY-MM-DD");
        if (!this.createdNotesMap.has(cdateKey)) {
            this.createdNotesMap.set(cdateKey, []);
        }
        const createdFiles = this.createdNotesMap.get(cdateKey);
        if (!createdFiles.some(f => f.path === file.path)) {
            createdFiles.push(file);
        }

        // Add to modifiedNotesMap if modified date is on a different day than creation date.
        const mdate = new Date(file.stat.mtime);
        if (!isSameDay(cdate, mdate)) {
            const mdateKey = moment(mdate).format("YYYY-MM-DD");
            if (!this.modifiedNotesMap.has(mdateKey)) {
                this.modifiedNotesMap.set(mdateKey, []);
            }
            const modifiedFiles = this.modifiedNotesMap.get(mdateKey);
            if (!modifiedFiles.some(f => f.path === file.path)) {
                modifiedFiles.push(file);
            }
        }
    }

    /**
     * Removes a file from all internal note data maps by its path.
     * @param {string} filePath The path of the file to remove.
     */
    removeFileFromMaps(filePath) {
        // Iterate through maps and remove any entries with the given file path.
        for (const [key, files] of this.createdNotesMap.entries()) {
            const updatedFiles = files.filter(f => f.path !== filePath);
            if (updatedFiles.length < files.length) {
                if (updatedFiles.length === 0) {
                    this.createdNotesMap.delete(key);
                } else {
                    this.createdNotesMap.set(key, updatedFiles);
                }
            }
        }
        for (const [key, files] of this.modifiedNotesMap.entries()) {
            const updatedFiles = files.filter(f => f.path !== filePath);
            if (updatedFiles.length < files.length) {
                if (updatedFiles.length === 0) {
                    this.modifiedNotesMap.delete(key);
                } else {
                    this.modifiedNotesMap.set(key, updatedFiles);
                }
            }
        }
    }

    /**
 * Checks if a file's metadata change affects any custom heatmaps.
 * Handles Tag filter changes only (other filter types handled by rename event).
 */
    async checkIfFileAffectsHeatmaps(file) {
        if (!file || !(file instanceof TFile)) {
            return false;
        }

        const oldMatches = this.fileToHeatmapCache.get(file.path) || new Set();
        const newMatches = await this.getMatchingHeatmapsForFile(file);

        // Update cache
        if (newMatches.size > 0) {
            this.fileToHeatmapCache.set(file.path, newMatches);
        } else {
            this.fileToHeatmapCache.delete(file.path);
        }

        return this.hasHeatmapMatchChanged(oldMatches, newMatches);
    }

    /**
     * Get all heatmap indices that a file matches.
     * Checks against all four filter types: Tag, Filename, File Path, File Type.
     */
    async getMatchingHeatmapsForFile(file) {
        const matches = new Set();

        this.plugin.settings.customHeatmaps.forEach((config, index) => {
            if (this._matchesHeatmapRule(file, config)) {
                matches.add(index);
            }
        });

        return matches;
    }

    /**
     * Compare two sets of heatmap matches to detect if matching state changed.
     */
    hasHeatmapMatchChanged(oldMatches, newMatches) {
        if (oldMatches.size !== newMatches.size) {
            return true;
        }

        for (const index of newMatches) {
            if (!oldMatches.has(index)) {
                return true;
            }
        }

        return false;
    }


    /**
     * Formats a file size in bytes into a human-readable string (B, KB, MB, GB).
     * @param {number} bytes The file size in bytes.
     * @returns {string} The formatted file size.
     */
    formatFileSize(bytes) {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        const fixed = i < 2 ? 0 : 1;
        return parseFloat((bytes / Math.pow(k, i)).toFixed(fixed)) + ' ' + sizes[i];
    }

    /**
     * Adds a new task to the scratchpad note using the format defined in settings.
     */
    async addNewTaskToScratchpad() {
        if (this.isScratchpadPreview || !this.noteTextarea || this.noteTextarea.disabled) {
            return;
        }

        const taskFormatSetting = this.plugin.settings.scratchpad?.taskFormat || "- [ ] ";
        const processed = this.processDatePlaceholders(taskFormatSetting);
        const textToInsert = processed.text;
        const ta = this.noteTextarea;

        // 1. Capture current state
        const selectionStart = ta.selectionStart;
        const textBeforeCursor = ta.value.substring(0, selectionStart);
        const textAfterCursor = ta.value.substring(selectionStart);

        // 2. Prepare new text and update the value
        const needsLeadingNewline = textBeforeCursor.length > 0 && !textBeforeCursor.endsWith("\n");
        const finalInsertionText = needsLeadingNewline ? "\n" + textToInsert : textToInsert;
        const newText = textBeforeCursor + finalInsertionText + textAfterCursor;
        ta.value = newText;

        // 3. Set the new cursor position
        const newCursorPosition = selectionStart + finalInsertionText.length - (textToInsert.length - processed.cursorOffset);
        ta.setSelectionRange(newCursorPosition, newCursorPosition);

        // 4. Give the textarea focus
        ta.focus();

        // 5. Save the new content immediately
        this.queueScratchpadSave(newText);
        await this.flushScratchpadSave();
        this.updateScratchpadSearchCount();
        this.updateScratchpadHighlights();

        // 6. Use an awaited Promise with a longer delay to ensure this runs LAST.
        await new Promise(resolve => window.setTimeout(resolve, 50)); // 50ms delay

        const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 20;
        const linesToCaret = ta.value.slice(0, newCursorPosition).split("\n").length;
        const targetScrollTop = (linesToCaret - 1) * lineHeight;

        // Directly set the scroll position as the final action.
        ta.scrollTop = targetScrollTop;
    }


    /**
     * Scans all Markdown files in the vault to build the initial `createdNotesMap`.
     */
    async buildCreatedNotesMap() {
        this.createdNotesMap.clear();
        const allNotes = this.app.vault.getMarkdownFiles();
        for (const file of allNotes) {
            if (this.isPathIgnored(file.path)) continue;

            const cdate = new Date(file.stat.ctime);
            const dateKey = moment(cdate).format("YYYY-MM-DD");
            if (!this.createdNotesMap.has(dateKey)) {
                this.createdNotesMap.set(dateKey, []);
            }
            this.createdNotesMap.get(dateKey).push(file);
        }
    }

    /**
     * Scans all Markdown files in the vault to build the initial `modifiedNotesMap`.
     */
    async buildModifiedNotesMap() {
        this.modifiedNotesMap.clear();
        const allNotes = this.app.vault.getMarkdownFiles();
        for (const file of allNotes) {
            if (this.isPathIgnored(file.path)) continue;

            const cdate = new Date(file.stat.ctime);
            const mdate = new Date(file.stat.mtime);
            if (!isSameDay(cdate, mdate)) {
                const dateKey = moment(mdate).format("YYYY-MM-DD");
                if (!this.modifiedNotesMap.has(dateKey)) {
                    this.modifiedNotesMap.set(dateKey, []);
                }
                if (!this.modifiedNotesMap.get(dateKey).some(f => f.path === file.path)) {
                    this.modifiedNotesMap.get(dateKey).push(file);
                }
            }
        }
    }

    /**
     * Scans all non-Markdown files in the vault to build the `assetCreationMap`.
     */
    async buildAssetCreationMap() {
        this.assetCreationMap.clear();
        const allFiles = this.app.vault.getFiles();
        const ignoreFolders = (this.plugin.settings.assetIgnoreFolders || []).map(f => f.toLowerCase().endsWith('/') ? f.toLowerCase() : f.toLowerCase() + '/');
        const hiddenTypes = (this.plugin.settings.hiddenAssetTypes || "")
            .split(',')
            .map(ext => ext.trim().toLowerCase())
            .filter(ext => ext.length > 0);

        for (const file of allFiles) {
            if (file.path.toLowerCase().endsWith('.md')) continue;
            if (hiddenTypes.includes(file.extension.toLowerCase())) continue; // Filter by extension

            const filePathLower = file.path.toLowerCase();
            if (ignoreFolders.some(folder => folder && filePathLower.startsWith(folder))) continue;

            const cdate = new Date(file.stat.ctime);
            const dateKey = moment(cdate).format("YYYY-MM-DD");
            if (!this.assetCreationMap.has(dateKey)) {
                this.assetCreationMap.set(dateKey, []);
            }
            this.assetCreationMap.get(dateKey).push(file);
        }
    }

    /**
     * Finds all asset files in the vault that are not linked to from any Markdown file.
     * @returns {Promise<Set<string>>} A promise that resolves to a Set of unused asset paths.
     */
    async getUnusedAssetPaths() {
        const allMarkdownFiles = this.app.vault.getMarkdownFiles();
        const referencedAssetPaths = new Set();

        for (const mdFile of allMarkdownFiles) {
            const cache = this.app.metadataCache.getFileCache(mdFile);
            if (!cache) continue;

            const linksAndEmbeds = [...(cache.embeds || []), ...(cache.links || [])];

            for (const ref of linksAndEmbeds) {
                const linkedFile = this.app.metadataCache.getFirstLinkpathDest(ref.link, mdFile.path);
                if (linkedFile && !linkedFile.path.toLowerCase().endsWith('.md')) {
                    referencedAssetPaths.add(linkedFile.path);
                }
            }
        }
        const allAssetPaths = this.app.vault.getFiles()
            .filter(file => !file.path.toLowerCase().endsWith('.md'))
            .map(file => file.path);

        const unusedAssetPaths = new Set(allAssetPaths.filter(assetPath => !referencedAssetPaths.has(assetPath)));
        return unusedAssetPaths;
    }

    _createBacklinkItem(container, noteFile, assetFile) {
        const itemEl = container.createDiv({ cls: 'cpwn-other-notes-popup-item' });

        if (this.isImageAsset(noteFile)) {
            const thumbnail = itemEl.createEl('img', { cls: 'cpwn-popup-asset-thumbnail' });
            thumbnail.src = this.app.vault.getResourcePath(noteFile);
        } else {
            setIcon(itemEl, 'file-text'); // Fallback to a generic icon
        }

        const titlePathWrapper = itemEl.createDiv({ cls: 'cpwn-note-title-path-wrapper' });
        titlePathWrapper.createDiv({ text: noteFile.basename, cls: 'cpwn-note-title' });
        if (noteFile.parent && noteFile.parent.path !== '/') {
            titlePathWrapper.createDiv({ text: noteFile.parent.path, cls: 'cpwn-note-path' });
        }

        itemEl.addEventListener('click', async (e) => {
            // Find the specific line where the asset is mentioned
            const cache = this.app.metadataCache.getFileCache(noteFile);
            let targetLine = 0;
            if (cache) {
                const allLinks = [...(cache.embeds || []), ...(cache.links || [])];
                for (const ref of allLinks) {
                    const linkedFile = this.app.metadataCache.getFirstLinkpathDest(ref.link, noteFile.path);
                    if (linkedFile && linkedFile.path === assetFile.path) {
                        targetLine = ref.position.start.line;
                        break;
                    }
                }
            }

            // Use the centralized handler, passing the line number
            this.handleFileClick(noteFile, e, { line: targetLine });
            this.hideFilePopup();
        });
    }

    isImageAsset(file) {
        const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'svg'];
        return imageExtensions.includes(file.extension.toLowerCase());
    }

    async showNotePopup(targetEl, noteFile) {
        this.hideFilePopup(); // Clear any existing popups
        this.popupEl = document.body.createEl('div', { cls: 'cpwn-other-notes-popup' });

        // --- 1. Header with Note Basename and Path ---
        const headerRow = this.popupEl.createEl('div', { cls: 'cpwn-popup-header' });

        headerRow.addEventListener('click', () => this.hideFilePopup());
        const titleContainer = headerRow.createEl('div', { cls: 'cpwn-popup-title-container' });
        titleContainer.createEl('div', { text: noteFile.basename, cls: 'cpwn-popup-header-title' });

        const closeBtn = headerRow.createDiv({ cls: 'cpwn-popup-close-btn' });
        setIcon(closeBtn, 'x');
        closeBtn.addEventListener('click', () => this.hideFilePopup());

        const contentWrapper = this.popupEl.createEl('div', { cls: 'cpwn-popup-content-wrapper' });
        const cache = this.app.metadataCache.getFileCache(noteFile);

        // --- PRE-FETCH: Find linked assets first to decide if a separator is needed ---
        const linkedAssets = [];
        if (cache) {
            const allLinks = [...(cache.embeds || []), ...(cache.links || [])];
            for (const ref of allLinks) {
                const linkedFile = this.app.metadataCache.getFirstLinkpathDest(ref.link, noteFile.path);
                if (linkedFile && !linkedFile.path.toLowerCase().endsWith('.md')) {
                    if (!linkedAssets.some(asset => asset.path === linkedFile.path)) {
                        linkedAssets.push(linkedFile);
                    }
                }
            }
        }

        // This flag determines if we need to show the separator.
        const hasAdditionalContent = linkedAssets.length > 0;

        // --- 2. File Details Section ---
        contentWrapper.createEl('h6', { text: 'Details', cls: 'cpwn-popup-section-header' });
        const infoContainer = contentWrapper.createDiv({ cls: 'cpwn-other-notes-popup-item is-clickable' });
        infoContainer.addEventListener('click', (e) => {
            this.handleFileClick(noteFile, e); // Use the new handler
            this.hideFilePopup();
        });

        setIcon(infoContainer, 'info');
        const infoWrapper = infoContainer.createEl('div', { cls: 'cpwn-note-title-path-wrapper' });

        const size = this.formatFileSize ? this.formatFileSize(noteFile.stat.size) : 'N/A';
        const created = this.formatDateTime ? this.formatDateTime(new Date(noteFile.stat.ctime)) : 'N/A';
        const modified = this.formatDateTime ? this.formatDateTime(new Date(noteFile.stat.mtime)) : 'N/A';

        infoWrapper.createDiv({ text: `Created: ${created}`, cls: 'cpwn-note-path' });
        infoWrapper.createDiv({ text: `Modified: ${modified}`, cls: 'cpwn-note-path' });
        infoWrapper.createDiv({ text: `Size: ${size}`, cls: 'cpwn-note-path' });
        infoWrapper.createDiv({ text: `Path: ${noteFile.path}`, cls: 'cpwn-note-path' });

        let tagsText = 'No tags';
        if (cache && cache.tags && cache.tags.length > 0) {
            const tagStrings = cache.tags.map(t => t.tag);
            const uniqueTags = [...new Set(tagStrings)].sort();
            tagsText = uniqueTags.join(', ');
        }
        infoWrapper.createDiv({ text: `Tags: ${tagsText}`, cls: 'cpwn-note-path' });


        // --- 2b. Pinned note highlight colors ---
        const colors = PINNED_HIGHLIGHT_COLORS;
        if (colors.length > 0) {

            const colorSection = contentWrapper.createEl('h6', { text: 'Highlight note', cls: 'cpwn-popup-section-header' });
            const swatchRow = colorSection.createDiv({ cls: 'cpwn-note-highlight-color-row' });

            const currentId =
                (this.plugin.settings.pinnedNoteColorsByPath || {})[noteFile.path] || null;

            colors.forEach(color => {
                const swatch = swatchRow.createDiv({ cls: 'cpwn-note-highlight-color-swatch' });
                swatch.style.backgroundColor = color.rgba;
                swatch.dataset.colorId = color.id;
                swatch.dataset.label = color.label;
                swatch.setAttr('title', color.label || 'Highlight note');


                if (color.id === currentId) swatch.addClass('is-selected');

                swatch.addEventListener('click', async (e) => {
                    e.stopPropagation();

                    const map = this.plugin.settings.pinnedNoteColorsByPath || {};
                    if (map[noteFile.path] === color.id) {
                        delete map[noteFile.path];
                        swatchRow.querySelectorAll('.cpwn-note-highlight-color-swatch')
                            .forEach(el => el.removeClass('is-selected'));
                    } else {
                        map[noteFile.path] = color.id;
                        swatchRow.querySelectorAll('.cpwn-note-highlight-color-swatch')
                            .forEach(el => el.removeClass('is-selected'));
                        swatch.addClass('is-selected');
                    }
                    this.plugin.settings.pinnedNoteColorsByPath = map;
                    await this.plugin.saveSettings();

                    this.applyPinnedNoteColorToRow(noteFile.path);
                });
            });
        }

        // --- 3. CONDITIONAL SEPARATOR & ASSETS SECTION ---
        // Only add the separator and the assets section if there are assets to show.
        if (hasAdditionalContent) {
            contentWrapper.createDiv({ cls: 'cpwn-popup-separator' });

            contentWrapper.createEl('h6', { text: 'Assets in Note', cls: 'cpwn-popup-section-header' });
            linkedAssets.forEach(assetFile => {
                this._createAssetListItem(contentWrapper, assetFile);
            });
        }

        // --- 4. Footer with Actions ---
        const footer = this.popupEl.createDiv({ cls: 'cpwn-popup-actions-footer' });
        footer.createDiv({ style: 'flex-grow: 1' });
        const deleteBtn = footer.createDiv({ cls: 'cpwn-popup-action-icon-btn mod-danger' });
        setIcon(deleteBtn, 'trash-2');
        deleteBtn.setAttribute('aria-label', 'Delete file');

        deleteBtn.addEventListener('click', () => {
            this.hideFilePopup();
            this.handleDeleteFile(noteFile);
        });

        // --- 5. Finalize and Display ---
        document.body.appendChild(this.popupEl);
        if (this.positionPopup) {
            this.positionPopup(targetEl);
        }

        this.popupEl.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimeout));
        this.popupEl.addEventListener('mouseleave', () => {
            this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), this.plugin.settings.popupHideDelay);
        });
    }

    positionPopup(targetEl) {
        if (!this.popupEl) return;

        const popupRect = this.popupEl.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        const margin = this.plugin.settings.popupGap;
        let finalTop = targetRect.bottom + margin;

        // Standard overflow check (keep this)
        if (finalTop + popupRect.height > viewportHeight) {
            finalTop = targetRect.top - popupRect.height - margin;
        }

        // Mobile-specific logic to force to bottom half
        if (Platform.isMobile) {
            const viewportMidpoint = viewportHeight / 2;
            if (finalTop < viewportMidpoint) {
                finalTop = viewportMidpoint; // Force it to start at the halfway mark
            }
        }

        // Ensure it doesn't go off the top of the screen after the mobile adjustment
        if (finalTop < 0) {
            finalTop = margin;
        }

        // Adjust left position as before
        let finalLeft = targetRect.left;
        if (finalLeft + popupRect.width > viewportWidth) {
            finalLeft = targetRect.right - popupRect.width;
        }
        if (finalLeft < 0) {
            finalLeft = margin;
        }

        this.popupEl.classList.add('cpwn-context-menu');
        this.popupEl.style.setProperty('--menu-top', `${finalTop}px`);
        this.popupEl.style.setProperty('--menu-left', `${finalLeft}px`);
    }

    getFileIconInfo(extension) {
        if (!extension) return { icon: 'file', color: 'var(--text-muted)' };

        switch (extension.toLowerCase()) {
            // Word / Documents
            case 'doc': case 'docx': case 'rtf': case 'txt': case 'md':
                return { icon: 'file-text', color: '#4b8bbd' };

            // Excel / Spreadsheets
            case 'xls': case 'xlsx': case 'csv': case 'ods':
                return { icon: 'file-spreadsheet', color: '#217346' };

            // PowerPoint
            case 'ppt': case 'pptx': case 'odp':
                // 'presentation' is standard Lucide, but 'monitor-play' or 'projection' are safe fallbacks
                return { icon: 'presentation', color: '#d24726' };

            // PDF Use 'file-text' as safe fallback if 'file-type-pdf' is missing
            // Or try 'file-digit' / 'file-scan' if available. 
            // For now, 'file-text' with Red color is the safest semantic match if specific icon missing.
            case 'pdf':
                return { icon: 'file-text', color: '#f40f02' };

            // Archives
            case 'zip': case 'rar': case '7z':
                return { icon: 'archive', color: '#e6c62f' }; // 'archive' is safer than 'file-archive'

            // Code
            case 'js': case 'css': case 'html': case 'json': case 'ts':
                return { icon: 'code', color: '#9d34da' };

            default:
                return { icon: 'file', color: 'var(--text-muted)' };
        }
    }

    _createAssetListItem(container, assetFile) {
        const itemEl = container.createDiv({ cls: 'cpwn-other-notes-popup-item is-clickable' });
        // Ensure flex layout works for the row
        itemEl.style.display = 'flex';
        itemEl.style.alignItems = 'center';
        itemEl.style.gap = '10px';
        itemEl.style.padding = '8px';

        // --- 1. THUMBNAIL / ICON AREA ---
        // Create a dedicated wrapper with FIXED dimensions to prevent shifting
        const mediaWrapper = itemEl.createDiv({ cls: 'cpwn-list-media-wrapper' });
        mediaWrapper.style.width = '40px';
        mediaWrapper.style.height = '40px';
        mediaWrapper.style.minWidth = '40px'; // Prevent shrinking
        mediaWrapper.style.borderRadius = '4px';
        mediaWrapper.style.overflow = 'hidden';
        mediaWrapper.style.display = 'flex';
        mediaWrapper.style.alignItems = 'center';
        mediaWrapper.style.justifyContent = 'center';
        mediaWrapper.style.backgroundColor = 'var(--background-secondary-alt)';
        mediaWrapper.style.border = '1px solid var(--background-modifier-border)';

        if (this.isImageAsset(assetFile)) {
            const thumbnail = mediaWrapper.createEl('img');
            thumbnail.src = this.app.vault.getResourcePath(assetFile);
            thumbnail.style.width = '100%';
            thumbnail.style.height = '100%';
            thumbnail.style.objectFit = 'cover';
        } else {
            // NON-IMAGE ICON
            const { icon, color } = this.getFileIconInfo(assetFile.extension);

            const iconEl = mediaWrapper.createDiv();
            setIcon(iconEl, icon);

            // Force icon size to fit nicely in the 40px box
            const svg = iconEl.querySelector('svg');
            if (svg) {
                svg.style.width = '24px';
                svg.style.height = '24px';
            }
            iconEl.style.color = color;
        }

        // --- 2. TEXT AREA ---
        const titlePathWrapper = itemEl.createDiv({ cls: 'cpwn-note-title-path-wrapper' });
        titlePathWrapper.style.flex = '1';
        titlePathWrapper.style.minWidth = '0'; // Allow text truncation
        titlePathWrapper.style.display = 'flex';
        titlePathWrapper.style.flexDirection = 'column';
        titlePathWrapper.style.lineHeight = '1.2';

        const titleEl = titlePathWrapper.createDiv({ text: assetFile.basename, cls: 'cpwn-note-title' });
        titleEl.style.fontWeight = 'var(--font-semibold)';
        titleEl.style.fontSize = 'var(--font-ui-small)';
        titleEl.style.whiteSpace = 'nowrap';
        titleEl.style.overflow = 'hidden';
        titleEl.style.textOverflow = 'ellipsis';

        if (assetFile.parent && assetFile.parent.path !== '/') {
            const pathEl = titlePathWrapper.createDiv({ text: assetFile.parent.path, cls: 'cpwn-note-path' });
            pathEl.style.color = 'var(--text-muted)';
            pathEl.style.fontSize = 'var(--font-ui-smaller)';
            pathEl.style.whiteSpace = 'nowrap';
            pathEl.style.overflow = 'hidden';
            pathEl.style.textOverflow = 'ellipsis';
        }

        // Add a click listener to open the asset file
        itemEl.addEventListener('click', (e) => {
            this.handleFileClick(assetFile, e);
            this.hideFilePopup();
        });
    }


    async showAssetPopup(targetEl, assetFile) {
        this.hideFilePopup();
        const backlinks = await this.findAssetBacklinks(assetFile);
        this.popupEl = createDiv({ cls: 'cpwn-other-notes-popup' });

        // --- 1. Header ---
        const headerRow = this.popupEl.createDiv({ cls: 'cpwn-popup-header' });
        const titleContainer = headerRow.createDiv({ cls: 'cpwn-popup-title-container' });
        titleContainer.createEl('div', { text: assetFile.name, cls: 'cpwn-popup-header-title' });
        const closeBtn = headerRow.createDiv({ cls: 'cpwn-popup-close-btn' });
        setIcon(closeBtn, 'x');
        headerRow.addEventListener('click', () => this.hideFilePopup());

        const contentWrapper = this.popupEl.createDiv({ cls: 'cpwn-popup-content-wrapper' });

        // --- 2. Asset Details & Preview (REFACTORED FOR CLEANER LAYOUT) ---
        contentWrapper.createEl('h6', { text: 'Details', cls: 'cpwn-popup-section-header' });

        // Create a dedicated container for details that allows stacking (Column Layout)
        const detailsContainer = contentWrapper.createDiv({ cls: 'cpwn-asset-details-container' });
        detailsContainer.style.display = 'flex';
        detailsContainer.style.flexDirection = 'column';
        detailsContainer.style.gap = '12px';
        detailsContainer.style.marginBottom = '15px';
        detailsContainer.style.cursor = 'pointer';

        // A. PREVIEW AREA (Top Box)
        const previewContainer = detailsContainer.createDiv({ cls: 'cpwn-asset-preview-large' });
        previewContainer.style.width = '100%';
        previewContainer.style.height = '140px';
        previewContainer.style.backgroundColor = 'var(--background-secondary-alt)';
        previewContainer.style.borderRadius = '8px';
        previewContainer.style.display = 'flex';
        previewContainer.style.alignItems = 'center';
        previewContainer.style.justifyContent = 'center';
        previewContainer.style.overflow = 'hidden';
        previewContainer.style.border = '1px solid var(--background-modifier-border)';

        if (this.isImageAsset(assetFile)) {
            const thumbnail = previewContainer.createEl('img', { cls: 'cpwn-popup-asset-thumbnail-large' });
            thumbnail.src = this.app.vault.getResourcePath(assetFile);
            thumbnail.style.maxWidth = '100%';
            thumbnail.style.maxHeight = '100%';
            thumbnail.style.objectFit = 'contain';
        } else {
            // NON-IMAGE PREVIEW
            const { icon, color } = this.getFileIconInfo(assetFile.extension);

            const iconWrapper = previewContainer.createDiv();
            iconWrapper.style.display = 'flex';
            iconWrapper.style.flexDirection = 'column';
            iconWrapper.style.alignItems = 'center';
            iconWrapper.style.gap = '8px';

            const iconEl = iconWrapper.createDiv();
            setIcon(iconEl, icon);

            // Force large icon size
            const svg = iconEl.querySelector('svg');
            if (svg) {
                svg.style.width = '64px';
                svg.style.height = '64px';
            }
            iconEl.style.color = color;

            // Extension Label
            iconWrapper.createDiv({
                text: assetFile.extension ? assetFile.extension.toUpperCase() : 'FILE',
                style: 'font-size: 12px; font-weight: bold; color: var(--text-muted);'
            });
        }

        // B. INFO TEXT AREA (Bottom Rows)
        const infoWrapper = detailsContainer.createDiv({ cls: 'cpwn-asset-info-text' });
        infoWrapper.style.display = 'flex';
        infoWrapper.style.flexDirection = 'column';
        infoWrapper.style.gap = '6px';

        // Helper to create consistent data rows
        const createInfoRow = (label, value) => {
            const row = infoWrapper.createDiv({ style: 'display: flex; justify-content: space-between; font-size: var(--font-ui-smaller);' });
            row.createSpan({ text: label, style: 'color: var(--text-muted);' });
            row.createSpan({ text: value, style: 'color: var(--text-normal); font-family: var(--font-monospace); text-align: right;' });
        };

        createInfoRow('Modified:', this.formatDateTime(new Date(assetFile.stat.mtime)));
        createInfoRow('Size:', this.formatFileSize(assetFile.stat.size));
        // Use shorter path display for cleanliness (parent folder only)
        const parentPath = assetFile.parent.path === '/' ? 'Root' : assetFile.parent.path;
        createInfoRow('Folder:', parentPath);

        // Click handler for the whole container
        detailsContainer.addEventListener('click', (e) => {
            this.handleFileClick(assetFile, e);
            this.hideFilePopup();
        });

        // --- 3. Backlinks Section ---
        if (backlinks.length > 0) {
            contentWrapper.createDiv({ cls: 'cpwn-popup-separator' });
            contentWrapper.createEl('h6', { text: `Used in ${backlinks.length} note(s)`, cls: 'cpwn-popup-section-header' });
            backlinks.forEach(noteFile => {
                this._createBacklinkItem(contentWrapper, noteFile, assetFile);
            });
        }

        // --- 4. Actions Section ---
        const footer = this.popupEl.createDiv({ cls: 'cpwn-popup-actions-footer' });

        // Copy Link Button on the far left
        const copyBtn = footer.createDiv({ cls: 'cpwn-popup-action-icon-btn' });
        setIcon(copyBtn, 'copy');
        copyBtn.setAttribute('aria-label', 'Copy markdown link');
        copyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isImage = this.isImageAsset(assetFile);
            const link = this.app.fileManager.generateMarkdownLink(assetFile, '');
            const linkText = isImage ? `!${link}` : link;

            navigator.clipboard.writeText(linkText).then(() => {
                new Notice('Link copied to clipboard');
            }).catch(err => {
                new Notice('Failed to copy link');
                console.error('Failed to copy link: ', err);
            });
            this.hideFilePopup();
        });

        // Info message or a spacer to push the delete button away
        if (backlinks.length === 0) {
            const infoMessage = footer.createDiv({ cls: 'cpwn-popup-info-message', style: 'flex-grow: 1; text-align: center;' });
            setIcon(infoMessage, 'info');
            infoMessage.createEl('span', { text: 'Not used in any notes.' });
        } else {
            // This spacer pushes the delete button to the far right
            footer.createDiv({ style: 'flex-grow: 1;' });
        }

        // Delete icon button on the far right
        const deleteBtn = footer.createDiv({ cls: 'cpwn-popup-action-icon-btn mod-danger' });
        setIcon(deleteBtn, 'trash-2');
        deleteBtn.setAttribute('aria-label', 'Delete asset');
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.hideFilePopup();
            this.handleDeleteFile(assetFile);
        });

        // --- 5. Finalize and Display ---
        document.body.appendChild(this.popupEl);
        this.positionPopup(targetEl);
        this.popupEl.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimeout));
        this.popupEl.addEventListener('mouseleave', () => {
            this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), this.plugin.settings.popupHideDelay);
        });
    }

    /**
     * Shows a confirmation modal and handles the permanent deletion of any file.
     * After deletion, it refreshes the notes and assets tabs.
     * @param {TFile} file - The file (note or asset) to delete.
     */
    async handleDeleteFile(file) {
        new ConfirmationModal(
            this.app,
            'Confirm deletion',
            `Are you sure you want to permanently delete "${file.name}"? This action cannot be undone.`,
            async () => {
                try {
                    await this.app.vault.trash(file, true); // true for permanent deletion
                    new Notice(`Deleted: ${file.name}`);

                    // Refresh all relevant views
                    this.populateNotes();
                    this.populateAssets();

                    // Also refresh the calendar to remove any dots associated with the file
                    this.renderCalendar();

                } catch (err) {
                    new Notice(`Error deleting file: ${err.message}`);
                    console.error("Error during file deletion:", err);
                }
            },
            'Yes, delete'
        ).open();
    }

    /**
     * Formats a date to show time if it's today, otherwise shows the full date.
     * @param {Date} date The date to format.
     * @returns {string} The formatted date string.
     */
    formatDateTime(date) {
        if (!date) return 'N/A';
        // Ensure you are using the moment.js library instance available in Obsidian
        const momentDate = moment(date);
        if (momentDate.isSame(new Date(), 'day')) {
            return momentDate.format('HH:mm');
        }
        return momentDate.format('DD-MM-YYYY');
    }

    /**
     * Formats file size in bytes into a human-readable string (KB, MB, etc.).
     * @param {number} bytes The size of the file in bytes.
     * @returns {string} The formatted file size string.
     */
    formatFileSize(bytes) {
        if (bytes === undefined || bytes === null) return 'N/A';
        if (bytes === 0) return '0 B';

        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(1024));

        return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(2))} ${units[i]}`;
    }

    applyPopupTrigger(element, file, type, isReorderable = false) {

        if (this.isReorderModeActive) {
            return; // Exit the function immediately
        }

        let longPressOccurred = false;
        const showPopup = () => {
            // This check ensures a setting for the new functionality exists.
            if (!this.plugin.settings.showNoteTooltips) return;

            if (type === 'note') {
                this.showNotePopup(element, file);
            } else { // 'asset'
                this.showAssetPopup(element, file);
            }
        };

        // 1. Mobile: Always use a long-press.
        if (Platform.isMobile) {
            let touchTimer;
            element.addEventListener('touchstart', () => {
                longPressOccurred = false;
                touchTimer = window.setTimeout(() => {
                    longPressOccurred = true;
                    // Special handling for reorderable items on mobile
                    if (isReorderable) {
                        if (navigator.vibrate) navigator.vibrate(50);
                        new Notice('Drag to reorder');
                    } else {
                        showPopup();
                    }
                }, 500);
            });

            const cancelTimer = () => window.clearTimeout(touchTimer);
            element.addEventListener('touchend', cancelTimer);
            element.addEventListener('touchmove', cancelTimer);
        } else {
            // 2. Desktop: Check the user's setting.
            if (this.plugin.settings.listPopupTrigger === 'hover') {
                let hoverTimeout;
                element.addEventListener('mouseenter', () => {
                    if (this.isDraggingNote || this.isPopupLocked || this.isMouseDown) return;
                    window.clearTimeout(this.hideTimeout);
                    this.hideFilePopup();
                    hoverTimeout = window.setTimeout(showPopup, this.plugin.settings.otherNoteHoverDelay);
                });
                element.addEventListener('mouseleave', () => {
                    window.clearTimeout(hoverTimeout);
                    this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), this.plugin.settings.popupHideDelay);
                });
            } else { // 'rightclick'
                element.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    showPopup();
                });
            }
        }

        // --- Primary Click Action ---
        element.addEventListener('click', (e) => {
            if (longPressOccurred) {
                longPressOccurred = false; // Reset for the next interaction
                return;
            }

            // Prevent click action if a drag handle was the target
            if (this.isDraggingNote && e.target.closest('.cpwn-drag-handle')) {
                return;
            }

            // Use the new centralized handler
            this.handleFileClick(file, e);
        });
    }

    groupAssets(assets) {
        const groups = {};
        const groupOrderMap = new Map();

        assets.forEach(file => {
            const monthKey = moment(file.stat.mtime).format('YYYY-MM');
            if (!groups[monthKey]) {
                groups[monthKey] = [];
                groupOrderMap.set(monthKey, {
                    key: monthKey,
                    label: moment(file.stat.mtime).format('MMMM YYYY')
                });
            }
            groups[monthKey].push(file);
        });

        const groupOrder = Array.from(groupOrderMap.values())
            .sort((a, b) => b.key.localeCompare(a.key)); // Sort descending by "YYYY-MM"

        return { groups, groupOrder };
    }

    /**
     * Renders the list of recent assets in the "Assets" tab.
     */
    async populateAssets() {
        if (!this.assetsContentEl) return;
        this.assetsContentEl.empty();

        const settings = this.plugin.settings;
        let unusedAssetPaths = new Set();

        if (settings.showUnusedAssetsIndicator || this.assetsSearchTerm.toLowerCase() === 'status:unlinked') {
            if (!this.isUnusedAssetCacheValid) {
                this.unusedAssetPathsCache = await this.getUnusedAssetPaths();
                this.isUnusedAssetCacheValid = true;
            }
            unusedAssetPaths = this.unusedAssetPathsCache;
        }

        const cutoff = moment().subtract(settings.assetsLookbackDays, 'days');
        const ignoreFolders = (settings.assetTabIgnoreFolders || []).map(f => f.toLowerCase().endsWith('/') ? f.toLowerCase() : f.toLowerCase() + '/');
        const hiddenTypes = (settings.hiddenAssetTypes || '').split(',').map(ext => ext.trim().toLowerCase()).filter(ext => ext.length > 0);

        const allAssets = this.app.vault.getFiles().filter(file => {
            if (file.path.toLowerCase().endsWith('.md') || hiddenTypes.includes(file.extension.toLowerCase())) return false;
            if (ignoreFolders.some(f => file.path.toLowerCase().startsWith(f))) return false;
            return moment(file.stat.mtime).isAfter(cutoff);
        });

        const searchTerm = this.assetsSearchTerm.toLowerCase();
        let filteredAssets;

        if (searchTerm === 'status:unlinked') {
            filteredAssets = allAssets.filter(file => unusedAssetPaths.has(file.path));
        } else if (searchTerm) {
            const parsedGroups = this.parseSearchQuery(searchTerm);
            filteredAssets = allAssets.filter(file =>
                searchTerm === "" ? true : this.searchMatches(file.name.toLowerCase(), parsedGroups)
            );
        } else {
            filteredAssets = allAssets;
        }

        filteredAssets.sort((a, b) => b.stat.mtime - a.stat.mtime);

        const groups = {
            today: [],
            yesterday: [],
            thisWeek: [],
            lastWeek: [],
        };

        const groupOrder = [
            { key: 'today', label: 'Today' },
            { key: 'yesterday', label: 'Yesterday' },
            { key: 'thisWeek', label: 'This week' },
            { key: 'lastWeek', label: 'Last week' },
        ];

        const now = moment();
        const startOfThisWeek = now.clone().startOf('week');
        const startOfLastWeek = now.clone().subtract(1, 'week').startOf('week');

        for (let i = 0; i < 12; i++) {
            const month = now.clone().subtract(i, 'months');
            const monthKey = month.format('YYYY-MM');
            if (!groups[monthKey]) {
                groups[monthKey] = [];
                groupOrder.push({ key: monthKey, label: month.format('MMMM YYYY') });
            }
        }

        groups['older'] = [];
        groupOrder.push({ key: 'older', label: 'Older' });

        filteredAssets.forEach(file => {
            const modTime = moment(file.stat.mtime);
            if (modTime.isSame(now, 'day')) {
                groups.today.push(file);
            } else if (modTime.isSame(now.clone().subtract(1, 'day'), 'day')) {
                groups.yesterday.push(file);
            } else if (modTime.isAfter(startOfThisWeek)) {
                groups.thisWeek.push(file);
            } else if (modTime.isAfter(startOfLastWeek)) {
                groups.lastWeek.push(file);
            } else {
                const monthKey = modTime.format('YYYY-MM');
                if (groups[monthKey]) {
                    groups[monthKey].push(file);
                } else {
                    groups.older.push(file);
                }
            }
        });

        if (filteredAssets.length === 0) {
            const message = searchTerm === 'status:unlinked' ? 'No unlinked assets found.' : 'No assets found.';
            this.assetsContentEl.createDiv({ text: message, cls: 'cpwn-task-group-empty-message' });
            return;
        }

        this.assetObserver = new IntersectionObserver((entries, observer) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const gridItem = entry.target;
                    const img = gridItem.querySelector('img[data-src]');
                    if (img) {
                        img.src = img.dataset.src;
                        img.removeAttribute('data-src');
                    }
                    observer.unobserve(gridItem);
                }
            });
        }, {
            root: this.assetsContentEl,
            rootMargin: "100px"
        });

        groupOrder.forEach(groupInfo => {
            const assetsInGroup = groups[groupInfo.key];

            if (assetsInGroup.length > 0) {
                const groupContainer = this.assetsContentEl.createDiv({ cls: 'cpwn-note-group-container' });

                const isMonthlyGroup = /^\d{4}-\d{2}$/.test(groupInfo.key);
                let isCollapsed;
                if (isMonthlyGroup) {
                    isCollapsed = this.collapsedAssetGroups[groupInfo.key] !== false;
                } else {
                    isCollapsed = this.collapsedAssetGroups[groupInfo.key] === true;
                }
                if (isCollapsed) groupContainer.addClass('cpwn-is-collapsed');

                const header = groupContainer.createDiv({ cls: 'cpwn-note-group-header' });
                const headerContent = header.createDiv({ cls: 'cpwn-note-group-header-content' });
                const collapseIcon = headerContent.createDiv({ cls: 'cpwn-note-group-collapse-icon' });
                setIcon(collapseIcon, 'chevron-down');
                headerContent.createSpan({ text: groupInfo.label });
                header.createDiv({ cls: 'cpwn-note-group-count', text: assetsInGroup.length.toString() });

                header.addEventListener('click', () => {
                    const isCurrentlyCollapsed = groupContainer.classList.toggle('cpwn-is-collapsed');
                    this.collapsedAssetGroups[groupInfo.key] = isCurrentlyCollapsed;
                    this.plugin.saveSettings();

                    if (!isCurrentlyCollapsed && this.isAssetsGridView) {
                        window.setTimeout(() => {
                            const gridItems = groupContainer.querySelectorAll('.cpwn-asset-grid-item img[data-src]');
                            gridItems.forEach(img => {
                                if (img.dataset.src) {
                                    this.assetObserver.observe(img.closest('.cpwn-asset-grid-item'));
                                }
                            });
                        }, 150);
                    }
                });

                const listWrapper = groupContainer.createDiv({ cls: 'cpwn-note-list-wrapper' });

                if (this.isAssetsGridView) {
                    listWrapper.addClass('assets-grid-view');
                    assetsInGroup.forEach(file => {
                        const item = listWrapper.createDiv({ cls: 'cpwn-asset-grid-item' });
                        this.applyPopupTrigger(item, file, 'asset');

                        const preview = item.createDiv({ cls: 'cpwn-asset-grid-preview' });

                        // --- UPDATED GRID VIEW LOGIC ---
                        if (this.isImageAsset(file)) {
                            const thumbnail = preview.createEl('img', { attr: { 'data-src': this.app.vault.getResourcePath(file) } });
                            thumbnail.alt = file.name;
                        } else {
                            // NEW: Use getFileIconInfo for Grid
                            const { icon, color } = this.getFileIconInfo(file.extension);

                            const iconWrapper = preview.createDiv({ cls: 'cpwn-asset-icon-wrapper' });
                            // Apply centering styling inline or via class
                            iconWrapper.style.display = 'flex';
                            iconWrapper.style.flexDirection = 'column';
                            iconWrapper.style.alignItems = 'center';
                            iconWrapper.style.justifyContent = 'center';
                            iconWrapper.style.width = '100%';
                            iconWrapper.style.height = '100%';
                            iconWrapper.style.backgroundColor = 'var(--background-secondary)';

                            const iconEl = iconWrapper.createDiv();
                            setIcon(iconEl, icon);
                            iconEl.style.color = color;

                            // Make SVG larger for grid view
                            const svg = iconEl.querySelector('svg');
                            if (svg) {
                                svg.style.width = '48px';
                                svg.style.height = '48px';
                            }

                            // Extension label
                            iconWrapper.createDiv({
                                text: file.extension ? file.extension.toUpperCase() : 'FILE',
                                style: 'font-size: 10px; font-weight: bold; color: var(--text-muted); margin-top: 6px;'
                            });
                        }
                        // --------------------------------

                        item.createDiv({ text: file.name, cls: 'cpwn-asset-grid-name' });
                        this.assetObserver.observe(item);
                    });
                } else {
                    // --- LIST VIEW ---
                    listWrapper.removeClass('assets-grid-view');
                    assetsInGroup.forEach(file => {
                        const row = listWrapper.createDiv({ cls: 'cpwn-note-row' });
                        this.applyPopupTrigger(row, file, 'asset');

                        // Ensure row alignment
                        row.style.display = 'flex';
                        row.style.alignItems = 'center'; // Center vertically

                        const isUnused = unusedAssetPaths.has(file.path);

                        // 1. TITLE WRAPPER (Icon + Title)
                        const titleWrapper = row.createDiv({ cls: 'cpwn-note-title-wrapper' });
                        titleWrapper.style.display = 'flex';
                        titleWrapper.style.alignItems = 'center';
                        titleWrapper.style.flex = '1';
                        titleWrapper.style.minWidth = '0'; // Allow title truncation

                        // 2. ICON CONTAINER (Fixed Width)
                        const iconContainer = titleWrapper.createDiv({ cls: 'cpwn-asset-icon-container' });
                        // CRITICAL: Force dimensions so icon doesn't collapse
                        iconContainer.style.width = '24px';
                        iconContainer.style.height = '24px';
                        iconContainer.style.minWidth = '24px';
                        iconContainer.style.display = 'flex';
                        iconContainer.style.alignItems = 'center';
                        iconContainer.style.justifyContent = 'center';
                        iconContainer.style.marginRight = '8px';

                        if (this.isImageAsset(file)) {
                            const thumbnail = iconContainer.createEl('img', { cls: 'cpwn-asset-thumbnail' });
                            thumbnail.src = this.app.vault.getResourcePath(file);
                            thumbnail.style.width = '100%';
                            thumbnail.style.height = '100%';
                            thumbnail.style.objectFit = 'cover';
                            thumbnail.style.borderRadius = '3px';
                        } else {
                            // NEW: Specific File Icons
                            const { icon, color } = this.getFileIconInfo(file.extension);
                            setIcon(iconContainer, icon);

                            // Style the SVG directly
                            const svg = iconContainer.querySelector('svg');
                            if (svg) {
                                svg.style.width = '18px';
                                svg.style.height = '18px';
                            }
                            iconContainer.style.color = color;
                        }

                        iconContainer.addEventListener('click', (e) => {
                            e.stopPropagation();
                            this.handleFileClick(file, e);
                        });

                        // 3. UNUSED INDICATOR
                        if (isUnused && settings.showUnusedAssetsIndicator) {
                            const actionIconContainer = titleWrapper.createDiv({ cls: 'cpwn-asset-action-icon' });
                            setIcon(actionIconContainer, 'trash');
                            actionIconContainer.style.marginRight = '5px'; // Spacing
                            actionIconContainer.addEventListener('click', (e) => {
                                e.stopPropagation();
                                this.handleDeleteFile(file);
                            });
                        }

                        // 4. TITLE TEXT
                        const titleEl = titleWrapper.createDiv({ text: file.name, cls: 'cpwn-note-title' });
                        // Remove padding/margins that might be throwing off alignment
                        titleEl.style.margin = '0';
                        titleEl.style.lineHeight = '1.2';

                        // 5. METADATA (Right Side)
                        const metaContainer = row.createDiv({ cls: 'note-meta-container' });
                        // Ensure meta container doesn't shrink
                        metaContainer.style.flexShrink = '0';
                        metaContainer.style.marginLeft = '10px';
                        metaContainer.createSpan({ text: this.formatFileSize(file.stat.size), cls: 'note-file-size' });
                        metaContainer.createSpan({ text: this.formatDateTime(new Date(file.stat.mtime)), cls: 'note-mod-date' });
                    });
                }

            }
        });
        this.assetsContentEl.style.opacity = '0';
        requestAnimationFrame(() => {
            this.assetsContentEl.style.transition = 'opacity 0.2s';
            this.assetsContentEl.style.opacity = '1';
        });
    }

    /**
     * Gets the final, ordered list of tabs to display, combining user-defined order
     * with the full list of possible tabs to ensure none are missing.
     * @returns {string[]} An array of tab keys in the correct order.
     */
    getFinalTabOrder() {
        const allPossibleTabs = Object.keys(this.plugin.settings.tabVisibility);
        const userTabOrder = this.plugin.settings.tabOrder || allPossibleTabs;
        // Use a Set to merge the user's order with all possible tabs, ensuring no duplicates and that new tabs are appended.
        const finalTabOrder = [...new Set([...userTabOrder, ...allPossibleTabs])];
        return finalTabOrder;
    }

    /**
     * Adds a non-Markdown file to the `assetCreationMap`.
     * @param {TFile} file The asset file to add.
     */
    addFileToAssetMap(file) {
        if (file.path.toLowerCase().endsWith('.md')) return;

        const ignoreFolders = (this.plugin.settings.assetIgnoreFolders || []).map(f => f.toLowerCase().endsWith('/') ? f.toLowerCase() : f.toLowerCase() + '/');
        const filePathLower = file.path.toLowerCase();
        if (ignoreFolders.some(folder => folder && filePathLower.startsWith(folder))) return;

        const cdate = new Date(file.stat.ctime);
        const dateKey = moment(cdate).format("YYYY-MM-DD");
        if (!this.assetCreationMap.has(dateKey)) {
            this.assetCreationMap.set(dateKey, []);
        }
        const assets = this.assetCreationMap.get(dateKey);
        if (!assets.some(f => f.path === file.path)) {
            assets.push(file);
        }
    }

    /**
     * Removes a non-Markdown file from the `assetCreationMap` by its path.
     * @param {string} filePath The path of the asset file to remove.
     */
    removeFileFromAssetMap(filePath) {
        if (filePath.toLowerCase().endsWith('.md')) return;

        for (const [key, files] of this.assetCreationMap.entries()) {
            const updatedFiles = files.filter(f => f.path !== filePath);
            if (updatedFiles.length < files.length) {
                if (updatedFiles.length === 0) {
                    this.assetCreationMap.delete(key);
                } else {
                    this.assetCreationMap.set(key, updatedFiles);
                }
            }
        }
    }

    /**
     * Adds hover event listeners to table headers to highlight the entire column.
     * This version fixes two bugs:
     * 1. A race condition on initial load by querying for rows inside the event listener.
     * 2. A state conflict by intelligently restoring the current week highlight on mouseleave.
     *
     * @param {HTMLTableRowElement} headerRow The <tr> element containing the header cells.
     * @param {HTMLTableSectionElement} tableBody The <tbody> element of the calendar table.
     */
    addColumnHighlighting(headerRow, tableBody) {
        if (!this.plugin.settings.enableColumnHighlight) return;

        const headerCells = headerRow.querySelectorAll("th");
        const highlightColor = document.body.classList.contains('cpwn-theme-dark')
            ? this.plugin.settings.rowHighlightColorDark
            : this.plugin.settings.rowHighlightColorLight;

        headerCells.forEach((th, colIndex) => {
            if (!th.textContent.trim()) return;

            th.addEventListener('mouseenter', () => {
                const rows = tableBody.querySelectorAll('tr');
                th.classList.add('column-hover');
                rows.forEach(row => row.children[colIndex]?.classList.add('column-hover'));
            });

            th.addEventListener('mouseleave', () => {
                const rows = tableBody.querySelectorAll('tr');
                th.classList.remove('column-hover');
                rows.forEach(row => row.children[colIndex]?.classList.remove('column-hover'));
            });
        });
    }

    /**
     * Populates a given HTML element with the styled month and year title,
     * respecting all user settings. This is the single source of truth for all titles.
     * @param {HTMLElement} targetEl The element to populate.
     * @param {Date} date The date to display.
     */
    populateStyledTitle(targetEl, date) {
        if (!targetEl) return;

        targetEl.empty();

        const format = this.plugin.settings.monthTitleFormat || "MMMM YYYY";
        const formatParts = format.split(' ');

        formatParts.forEach((part, index) => {
            const isYear = /[Yy]/.test(part);

            targetEl.createSpan({
                cls: isYear ? 'cpwn-month-title-year' : 'cpwn-month-title-month',
                text: moment(date).format(part)
            });

            // If this is not the last part, append a NON-BREAKING space.
            // This is the only reliable way to ensure a space is rendered in a flex container.
            if (index < formatParts.length - 1) {
                targetEl.appendText('\u00A0'); // This is the unicode for a non-breaking space (&nbsp;)
            }
        });
    }

    /**
     * Formats the period and week numbers according to the user's preference.
     * @param {number} period The period number.
     * @param {number} week The week number.
     * @returns {string} The formatted string.
     */
    formatPW(period, week) { return this.plugin.settings.pwFormat.replace('#', period).replace('#', week); }

    /**
     * Renders the infinite-scrolling vertical calendar view.
     * @param {HTMLElement} container The parent element to render into.
     */
    renderVerticalCalendar(container) {
        this.intersectionObserver?.disconnect();

        this.verticalScrollerEl = container.createDiv("cpwn-vertical-calendar-scroller");

        const initialMonthId = `cpwn-month-${this.displayedMonth.getFullYear()}-${this.displayedMonth.getMonth()}`;

        const yearsPast = this.plugin.settings.verticalViewYearsPast || 1;
        const yearsFuture = this.plugin.settings.verticalViewYearsFuture || 1;
        const monthsBack = 0 - (yearsPast * 12);
        const monthsForward = ((yearsFuture) * 12);

        // OPTIMIZATION 1: Use DocumentFragment
        // Instead of appending to 'this.verticalScrollerEl' 24+ times, we append to this fragment
        // and then append the fragment ONCE at the end.
        const fragment = document.createDocumentFragment();

        for (let i = monthsBack; i <= monthsForward; i++) {
            const monthDate = new Date(this.displayedMonth.getFullYear(), this.displayedMonth.getMonth() + i, 1);

            // Create wrapper div in the fragment
            const monthWrapper = fragment.createDiv({ cls: "cpwn-vertical-month-wrapper" });
            monthWrapper.id = `cpwn-month-${monthDate.getFullYear()}-${monthDate.getMonth()}`;

            // --- Title Logic (Preserved) ---
            const monthTitleEl = monthWrapper.createEl("h3", { cls: "cpwn-vertical-month-title cpwn-vertical-title-hoverable" });
            monthTitleEl.classList.add('cpwn-clickable');

            this.populateStyledTitle(monthTitleEl, monthDate);

            const monthColor = this.plugin.settings.monthTitleColor || 'var(--text-normal)';
            const yearColor = this.plugin.settings.yearTitleColor || 'var(--text-accent)';
            monthTitleEl.style.setProperty('--hover-month-color', monthColor);
            monthTitleEl.style.setProperty('--hover-year-color', yearColor);

            monthTitleEl.addEventListener('click', () => {
                this.displayedMonth = monthDate;
                this.isVerticalView = false;
                this.render();
            });

            // --- Table Logic ---
            const table = monthWrapper.createEl("table", { cls: "cpwn-period-calendar-table" });
            const thead = table.createEl("thead");
            const headerRow = thead.createEl("tr");

            if (this.plugin.settings.showPWColumn) headerRow.createEl("th", { text: " " });
            if (this.plugin.settings.showWeekNumbers) headerRow.createEl("th", { text: this.plugin.settings.weekNumberColumnLabel });

            const startDayOffset = this.plugin.settings.weekStartDay === 'monday' ? 1 : 0;
            for (let d = 0; d < 7; d++) {
                const dayIndex = (d + startDayOffset) % 7;
                headerRow.createEl("th", { text: moment().day(dayIndex).format("ddd").toUpperCase() });
            }

            // Today highlight
            if (this.plugin.settings.highlightTodayDayHeader) {
                const today = new Date();
                if (monthDate.getFullYear() === today.getFullYear() && monthDate.getMonth() === today.getMonth()) {
                    const todayHeaderIndex = Array.from(headerRow.children).findIndex(th => th.textContent.toLowerCase() === moment(today).format("ddd").toLowerCase());
                    if (todayHeaderIndex !== -1) headerRow.children[todayHeaderIndex].addClass("cpwn-today-day-header");
                }
            }

            const tbody = table.createEl("tbody");
            this.generateMonthGrid(monthDate, tbody);
            this.addColumnHighlighting(headerRow, tbody);
        }

        // OPTIMIZATION 1 APPLIED: Append everything at once
        this.verticalScrollerEl.appendChild(fragment);

        // OPTIMIZATION 2: Defer Scrolling
        // Use requestAnimationFrame to let the browser paint the new nodes first.
        // This prevents "Forced Reflow" violations caused by calling scrollIntoView immediately after append.
        window.requestAnimationFrame(() => {
            this.isProgrammaticScroll = true;

            const initialEl = this.verticalScrollerEl.querySelector(`#${initialMonthId}`);
            if (initialEl) {
                initialEl.scrollIntoView({ block: 'start' });
            }

            // Clear flag after animation settles
            window.setTimeout(() => {
                this.isProgrammaticScroll = false;
            }, 300);
        });

        // Scroll Listener (Preserved)
        this.verticalScrollerEl.addEventListener('scroll', () => {
            if (this.isProgrammaticScroll) return;

            window.clearTimeout(this.titleUpdateTimeout);
            this.titleUpdateTimeout = window.setTimeout(() => {
                // Throttle this calculation
                window.requestAnimationFrame(() => {
                    const scrollerRect = this.verticalScrollerEl.getBoundingClientRect();
                    const scrollerTop = scrollerRect.top;

                    // Optimization: Use elementFromPoint or simple offset checks if possible, 
                    // but your loop logic is acceptable if throttled.
                    // We keep your existing logic for correctness, just ensure it's inside the timeout/rAF.
                    let topmostVisibleMonth = null;
                    let smallestTopValue = Infinity;

                    const monthElements = this.verticalScrollerEl.querySelectorAll('.cpwn-vertical-month-wrapper');
                    for (const monthEl of monthElements) {
                        const rect = monthEl.getBoundingClientRect();
                        const monthTop = rect.top;

                        // Break early optimization: if we found a month way below, stop looking
                        // (assuming elements are in order)
                        if (monthTop > scrollerRect.bottom) break;

                        if (monthTop < scrollerTop && monthTop > smallestTopValue) {
                            smallestTopValue = monthTop;
                            topmostVisibleMonth = monthEl;
                        }
                    }

                    if (topmostVisibleMonth) {
                        const [, year, month] = topmostVisibleMonth.id.split('-').map(Number);
                        if (this.displayedMonth.getFullYear() !== year || this.displayedMonth.getMonth() !== month) {
                            this.displayedMonth = new Date(year, month, 1);
                            this.updateMonthTitle();
                            this.updateTodayBtnAriaLabel();
                        }
                    }
                });
            }, 100);
        });
    }

    async onClose() {
        this.scratchpadClosed = true;
        const saving = this.flushScratchpadSave();
        this.clearTodoistModalCloseWatcher();
        this.taskProvider?.unload();
        this.assetObserver?.disconnect();
        this.intersectionObserver?.disconnect();
        if (this.themeObserver) {
            this.themeObserver.disconnect();
            this.themeObserver = null;
        }
        if (this.dailyRefreshTimeout) window.clearTimeout(this.dailyRefreshTimeout);
        if (this.todoistExternalRefreshTimer) {
            window.clearTimeout(this.todoistExternalRefreshTimer);
            this.todoistExternalRefreshTimer = null;
        }
        this.stopTodoistTaskAutoRefresh();
        if (this.statusBarObserver) this.statusBarObserver.disconnect();

        if (this.alertTimeout) window.clearTimeout(this.alertTimeout);
        if (this.scratchpadReloadTimeout) window.clearTimeout(this.scratchpadReloadTimeout);
        if (this.popupEl) {
            this.popupEl.remove();
            this.popupEl = null;
        }
        await saving;
    }

    /**
    * A helper function to create a standardized search input with a clear button.
    * @param {HTMLElement} container The parent element.
    * @param {string} placeholder The placeholder text for the input.
    * @param {(term: string) => void} onInput The callback function to execute on input.
    * @returns {HTMLInputElement} The created input element.
    */
    setupSearchInput(container, placeholder, suggestionItems, onInput) {
        const inputEl = container.createEl("input", {
            type: "text",
            placeholder: placeholder,
            cls: "cpwn-pm-search-input" // Use a consistent class
        });

        // Attach the suggester, passing the onInput callback to be used upon selection.
        if (suggestionItems && suggestionItems.length > 0) {
            new FilterSuggest(this.app, inputEl, suggestionItems, onInput);
        }

        // Create the clear button inside this function
        const clearButton = container.createDiv({ cls: "cpwn-search-input-clear-btn" });
        setIcon(clearButton, "x");

        clearButton.addEventListener('click', () => {
            const wasFocused = document.activeElement === inputEl;

            inputEl.value = "";
            inputEl.dispatchEvent(new Event('input'));

            if (wasFocused) {
                inputEl.focus();
            }
        });

        inputEl.addEventListener("input", (e) => {
            const term = e.target.value;
            clearButton.style.visibility = term ? 'visible' : 'hidden';
            onInput(term);
        });

        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                inputEl.value = '';
                inputEl.dispatchEvent(new Event('input'));
            } else if (e.key === 'Enter') {
                // Check if the suggester is active. If so, let it handle the event.
                const suggester = this.app.workspace.activeEditorSuggest;
                if (!suggester || !suggester.isOpen) {
                    e.preventDefault();
                    onInput(inputEl.value); // Manually trigger search on Enter
                }
            } else if (e.key === 'ArrowDown') {
                // Check if the suggester is active. If so, do not interfere.
                const suggester = this.app.workspace.activeEditorSuggest;
                if (suggester && suggester.isOpen) {
                    return;
                }

                // If no suggester, proceed with custom navigation.
                e.preventDefault();
                const contentEl = this.activeTab === 'notes' ? this.notesContentEl : this.tasksContentEl;
                const firstItem = contentEl.querySelector('.cpwn-note-row, .cpwn-task-row');
                if (firstItem) {
                    firstItem.focus();
                }
            }
        });

        if (this.app.isMobile) {
            inputEl.addEventListener('focus', () => {
                this.calendarWasCollapsedForEditing = true;
                // This call handles state, class, AND icon.
                this.toggleCalendar(true);
            });

            inputEl.addEventListener('blur', (e) => {
                // Prevent race condition
                if (e.relatedTarget === this.collapseBtn) return;

                // Otherwise, proceed with auto-expansion logic.
                if (this.calendarWasCollapsedForEditing) {
                    this.calendarWasCollapsedForEditing = false;
                    this.toggleCalendar(false);
                }
            });
        }
        return inputEl;
    }

    /**
     * Sets up the tab container, creating draggable tabs with click and double-click behaviors.
     * @param {HTMLElement} tabContainer The parent element for the tabs.
     * @param {(tab: string) => void} switchTabs The function to call when a tab is clicked.
     * @returns {Object.<string, HTMLElement>} A map of tab keys to their corresponding HTML elements.
     */
    setupDraggableTabs(tabContainer, switchTabs) {
        tabContainer.empty();
        const tabOrder = this.getFinalTabOrder()
            .filter(key => this.plugin.settings.tabVisibility[key]);

        const tabElements = {};
        const tooltipLabels = {
            scratch: "Scratchpad",
            notes: "Recent notes",
            pinned: "Pinned notes",
            tasks: "Tasks",
            assets: "Assets",
            dashboard: 'Dashboard'
        };

        for (const key of tabOrder) {
            const tabEl = tabContainer.createDiv({ cls: "cpwn-note-tab" });
            this.getTabLabel(tabEl, key);
            tabEl.dataset.tabKey = key;

            const initialTooltip = key === 'notes'
                ? (this.notesViewMode === 'pinned' ? tooltipLabels.pinned : tooltipLabels.notes)
                : tooltipLabels[key];
            tabEl.setAttribute('aria-label', initialTooltip);

            tabElements[key] = tabEl;

            tabEl.addEventListener("click", async (e) => {
                if (key === 'scratch' && e.shiftKey) {
                    this.openScratchpadFile(true); // Force new tab
                    return;
                }

                if (this.activeTab === key) {
                    // This is a second click on an already active tab, which triggers a special action.
                    if (key === 'scratch') {
                        this.openScratchpadFile();
                    } else if (key === 'tasks') {
                        const currentGroupBy = this.plugin.settings.taskGroupBy;
                        const newGroupBy = currentGroupBy === 'date' ? 'tag' : 'date';
                        this.plugin.settings.taskGroupBy = newGroupBy;

                        await this.plugin.saveData(this.plugin.settings);
                        this.getTabLabel(tabEl, 'tasks');
                        await this.populateTasks();

                    } else if (key === 'assets') {
                        this.isAssetsGridView = !this.isAssetsGridView;
                        this.getTabLabel(tabEl, 'assets');
                        await this.populateAssets();
                        this.isAssetsGridView ? 'grid' : 'list';
                    } else if (key === 'notes') {
                        this.notesViewMode = this.notesViewMode === 'recent' ? 'pinned' : 'recent';
                        this.plugin.settings.notesViewMode = this.notesViewMode;
                        await this.plugin.saveData(this.plugin.settings);

                        this.getTabLabel(tabEl, 'notes');
                        const newTooltip = this.notesViewMode === 'pinned' ? tooltipLabels.pinned : tooltipLabels.notes;
                        tabEl.setAttribute('aria-label', newTooltip);

                        if (this.notesSearchInputEl) {
                            this.notesSearchInputEl.placeholder = this.notesViewMode === 'pinned' ? 'Filter pinned notes...' : 'Filter recent notes...';
                        }

                        await this.populateNotes();
                    } else if (key === 'dashboard') {

                        // Toggle between the two dashboard views
                        this.dashboardViewMode = this.dashboardViewMode === 'creation' ? 'tasks' : 'creation';
                        this.getTabLabel(tabEl, 'dashboard');
                        if (this.dashboardViewMode === 'tasks') { this.lastTasksState = ''; }

                        await this.populateDashboard();

                    }
                } else {
                    // This is a first click, just switch to the tab.
                    switchTabs(key);
                }
            });

            tabEl.draggable = true;
            tabEl.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', key);
                e.dataTransfer.effectAllowed = 'move';
                window.setTimeout(() => tabEl.classList.add('dragging'), 0);
            });

            tabEl.addEventListener('dragend', () => tabEl.classList.remove('dragging'));

            tabEl.addEventListener('dragover', (e) => {
                e.preventDefault();
                const target = e.currentTarget;
                const rect = target.getBoundingClientRect();
                const isAfter = e.clientX > rect.left + rect.width / 2;

                target.classList.remove('drag-over-indicator-before', 'drag-over-indicator-after');
                if (isAfter) {
                    target.classList.add('drag-over-indicator-after');
                } else {
                    target.classList.add('drag-over-indicator-before');
                }
            });

            tabEl.addEventListener('dragleave', (e) => {
                e.currentTarget.classList.remove('drag-over-indicator-before', 'drag-over-indicator-after');
            });

            tabEl.addEventListener('drop', async (e) => {
                e.preventDefault();
                e.currentTarget.classList.remove('drag-over-indicator-before', 'drag-over-indicator-after');

                const draggedKey = e.dataTransfer.getData('text/plain');
                const targetKey = e.currentTarget.dataset.tabKey;
                if (draggedKey === targetKey) return;

                const rect = e.currentTarget.getBoundingClientRect();
                const isAfter = e.clientX > rect.left + rect.width / 2;

                let currentOrder = this.plugin.settings.tabOrder;
                const newOrder = currentOrder.filter(k => k !== draggedKey);
                const targetIndex = newOrder.indexOf(targetKey);

                if (isAfter) {
                    newOrder.splice(targetIndex + 1, 0, draggedKey);
                } else {
                    newOrder.splice(targetIndex, 0, draggedKey);
                }

                this.plugin.settings.tabOrder = newOrder;
                await this.plugin.saveData(this.plugin.settings);

                newOrder.forEach(k => tabContainer.appendChild(tabElements[k]));
            });
        }
        return tabElements;
    }

    updateDayHeaderHighlight() {
        // 1. If the header row doesn't exist yet, do nothing.
        if (!this.calendarHeaderRowEl) return;

        // 2. Get all the header cells ('th' elements).
        const headers = this.calendarHeaderRowEl.querySelectorAll('th');
        const today = new Date();

        // 3. IMPORTANT: Remove the highlight from every header first to reset them.
        headers.forEach(th => th.classList.remove('cpwn-today-day-header'));

        // 4. If the user has this feature turned off in settings, stop here.
        if (!this.plugin.settings.highlightTodayDayHeader) {
            return;
        }

        // 5. Check if the month/year being displayed is the actual current month/year.
        const isCurrentMonth = this.displayedMonth.getFullYear() === today.getFullYear() &&
            this.displayedMonth.getMonth() === today.getMonth();

        // 6. Only if it IS the current month, apply the highlight.
        if (isCurrentMonth) {
            const todayDayOfWeek = today.getDay(); // Sunday=0, Monday=1...
            const weekStartsOnMonday = this.plugin.settings.weekStartDay === 'monday';

            let todayColumnIndex;
            if (weekStartsOnMonday) {
                todayColumnIndex = (todayDayOfWeek === 0) ? 6 : todayDayOfWeek - 1; // Mon=0, Tue=1..Sun=6
            } else {
                todayColumnIndex = todayDayOfWeek; // Sun=0, Mon=1...
            }

            // Account for the extra columns you might have (PW, WeekNr)
            let offset = 0;
            if (this.plugin.settings.showPWColumn) offset++;
            if (this.plugin.settings.showWeekNumbers) offset++;

            const targetTh = headers[todayColumnIndex + offset];
            if (targetTh) {
                targetTh.classList.add('cpwn-today-day-header');
            }
        }
    }

    updateAlertHeader() {
        // FIX 1: DETACHMENT CHECK
        // If we have a reference to an icon, but it's no longer in the document body 
        // (because the header was rebuilt), null it out so we force a recreate.
        if (this.headerAlertIconEl && !document.body.contains(this.headerAlertIconEl)) {
            this.headerAlertIconEl = null;
        }

        const alerts = this.getAlertingTasks();

        // FIX 2: RECREATION LOGIC
        // If the icon is missing (was never created OR was just nulled out above)
        if (!this.headerAlertIconEl) {
            if (this.monthNameEl && document.body.contains(this.monthNameEl)) {
                this.headerAlertIconEl = this.monthNameEl.createSpan({ cls: 'cpwn-header-alert-icon' });
                setIcon(this.headerAlertIconEl, 'bell');
            } else {
                // If the header doesn't exist yet, we can't draw the icon. 
                // It will be drawn when render() finishes and calls this method again.
                return;
            }
        }

        // 1. NO ALERTS? HIDE AND RESET.
        if (alerts.length === 0) {
            this.isAlertSnoozed = false;
            this.snoozedAlertsTimestamp = null;
            this.headerAlertIconEl.style.display = 'none';
            this.headerAlertIconEl.removeClass('is-alerting');

            // Clear events to prevent memory leaks
            this.headerAlertIconEl.onclick = null;
            this.headerAlertIconEl.onmouseenter = null;
            this.headerAlertIconEl.onmouseleave = null;
            return;
        }

        // 2. ALERTS EXIST. CHECK SNOOZE STATUS.
        // If a NEW alert has arrived since the snooze timestamp, wake up!
        if (this.isAlertSnoozed && this.snoozedAlertsTimestamp) {
            const hasNewAlerts = alerts.some(a => a.time.isAfter(this.snoozedAlertsTimestamp));
            if (hasNewAlerts) {
                this.isAlertSnoozed = false;
            }
        }

        //Code for OS notifications
        if (!this.lastAlertNotifyTimestamp) {
            this.lastAlertNotifyTimestamp = null;
        }

        /*
        if (!this.isAlertSnoozed && alerts.length > 0) {
            var newestTime = alerts.reduce(function (max, a) {
                return !max || a.time.isAfter(max) ? a.time : max;
            }, null);

            if (!this.lastAlertNotifyTimestamp || newestTime.isAfter(this.lastAlertNotifyTimestamp)) {
                const first = alerts[0];
                var body = (first.task && (first.task.description || first.task.text)) ||
                    (alerts.length + " alerting task(s)");
                this.plugin.notify("Task alert", body);
                this.lastAlertNotifyTimestamp = newestTime;
            }
        }
        */
        if (!this.isAlertSnoozed && alerts.length > 0) {
            var newestTime = alerts.reduce(function (max, a) {
                return !max || a.time.isAfter(max) ? a.time : max;
            }, null);

            if (!this.lastAlertNotifyTimestamp || newestTime.isAfter(this.lastAlertNotifyTimestamp)) {
                // Use the first alerting task for the notification body
                const first = alerts[0];

                // --- CHANGED LINE ---
                const body = this.formatTaskForNotification(first);

                this.plugin.notify("Task alert", body);
                this.lastAlertNotifyTimestamp = newestTime;
            }
        }


        // 3. UPDATE UI STATE
        // Show icon in all cases if alerts > 0
        this.headerAlertIconEl.style.display = 'inline-flex';

        // FORCE SHOW
        this.headerAlertIconEl.removeAttribute('aria-label');

        if (this.isAlertSnoozed) {
            this.headerAlertIconEl.removeClass('is-alerting'); // Stop animation
        } else {
            this.headerAlertIconEl.addClass('is-alerting'); // Start animation
        }

        // 4. PREPARE DATA FOR POPUP
        const taskObjects = alerts.map(a => a.task);
        const popupData = { tasks: taskObjects, isAlertPopup: true };
        const popupTitle = `${alerts.length} Alerting Task${alerts.length > 1 ? 's' : ''}`;

        // 5. ATTACH EVENTS
        // Always attach these, even if snoozed!

        // Hover (Desktop)
        this.headerAlertIconEl.onmouseenter = () => {
            if (this.isPopupLocked) return;
            window.clearTimeout(this.hideTimeout);
            this.hideFilePopup();

            this.hoverTimeout = window.setTimeout(() => {
                this.showFilePopup(this.headerAlertIconEl, popupData, popupTitle);
            }, 200);
        };

        this.headerAlertIconEl.onmouseleave = () => {
            window.clearTimeout(this.hoverTimeout);
            this.hideTimeout = window.setTimeout(() => {
                this.hideFilePopup();
            }, this.plugin.settings.popupHideDelay);
        };

        // Click (Snooze / Toggle Popup)
        this.headerAlertIconEl.onclick = (e) => {
            e.stopPropagation();

            if (!this.isAlertSnoozed) {
                // ACTION: SNOOZE
                this.isAlertSnoozed = true;
                this.snoozedAlertsTimestamp = moment();
                this.headerAlertIconEl.removeClass('is-alerting');

                this.plugin.notify("Alerts snoozed", "You can re-open them from the alert icon.");
            }

            // ACTION: TOGGLE POPUP (Always allow checking alerts)
            if (this.popupEl && this.popupEl.style.display !== 'none') {
                this.hideFilePopup();
            } else {
                this.showFilePopup(this.headerAlertIconEl, popupData, popupTitle);
            }
        };
    }


    formatTaskForNotification(alertEntry) {
        const task = alertEntry.task || {};

        // --- DEFINE YOUR TEMPLATE HERE ---
        const template = "{title} · {due} · {note}";

        let rawTitle =
            task.description ||
            task.text ||
            alertEntry.text ||
            '(untitled task)';

        // 1. STRIP ALERTS (Emoji & Dataview)
        // - Matches ⏰ followed by date/time (e.g. "⏰ 2025-01-01 10:00" or "⏰ 10:00")
        // - Matches Dataview inline field [alert:: ...]
        const alertRegex = /⏰\s*(\d{4}-\d{2}-\d{2})?\s*(\d{1,2}:\d{2})|\[alert::[^\]]*\]/gi;

        // Clean and trim extra spaces left behind
        const title = rawTitle.replace(alertRegex, '').replace(/\s{2,}/g, ' ').trim();

        const due =
            (task.dueDate && moment(task.dueDate).format('YYYY-MM-DD')) ||
            '';

        const noteTitle =
            task.file && task.file.basename ? task.file.basename : '';

        let output = template
            .replace('{title}', title)
            .replace('{due}', due ? due : 'No due date')
            .replace('{note}', noteTitle);

        return output;
    }


    /**
     * The main render function for the entire view. It builds the DOM from scratch.
     */
    async render() {
        // Determine the first visible tab to be the default active tab.
        const finalTabOrder = this.getFinalTabOrder();
        const visibleTabs = finalTabOrder.filter(key => this.plugin.settings.tabVisibility[key]);

        // Only reset the active tab if it's not set or has become invisible
        if (!this.activeTab || !visibleTabs.includes(this.activeTab)) {
            this.activeTab = visibleTabs[0] || null;
        }

        this.containerEl.empty();
        const container = this.containerEl.createDiv("cpwn-period-month-container");
        container.addClass(`layout-${this.plugin.settings.calendarLayout}`);
        container.addClass(`today-style-${this.plugin.settings.todayHighlightStyle}`);
        container.toggleClass("hide-grid", !this.plugin.settings.showCalendarGridLines);
        container.classList.toggle("cpwn-calendar-collapsed", this.isCalendarCollapsed);
        container.toggleClass("cpwn-vertical-view-active", this.isVerticalView);
        container.toggleClass('monday-start', this.plugin.settings.weekStartDay === 'monday');

        // Add weekend shading classes
        if (this.plugin.settings.highlightWeekends) {
            container.addClass('weekend-shading-enabled');
        }

        if (this.plugin.settings.showPWColumn) {
            container.addClass('has-pw-column');
        }

        if (this.plugin.settings.showWeekNumbers) {
            container.addClass('has-week-numbers');
        }

        // --- Header and Navigation ---
        const headerDiv = container.createDiv("cpwn-month-header");
        this.monthNameEl = headerDiv.createDiv({ cls: "cpwn-month-header-title" });
        this.updateMonthTitle();

        this.headerAlertIconEl = this.monthNameEl.createSpan({ cls: 'cpwn-header-alert-icon' });
        this.headerAlertIconEl.style.display = 'none'; // Hide by default
        setIcon(this.headerAlertIconEl, 'bell');

        this.monthNameEl.addEventListener('click', () => {
            // 1. Update State (Fast & Synchronous)
            // We update state immediately so any logic checking it sees the new value.
            this.isProgrammaticScroll = true;
            this.isVerticalView = !this.isVerticalView;

            // 2. Defer Rendering (The "Heavy" Part)
            // requestAnimationFrame ensures the browser paints the current frame first.
            // setTimeout(..., 0) pushes the execution to the end of the event loop stack.
            window.requestAnimationFrame(() => {
                window.setTimeout(() => {
                    this.render();

                    // 3. Clear Flag (Keep your existing timeout logic, but nest it here)
                    window.setTimeout(() => {
                        this.isProgrammaticScroll = false;
                    }, 800);
                }, 0);
            });
        });


        const navDiv = headerDiv.createDiv({ cls: "cpwn-month-header-nav" });

        const backBtn = navDiv.createEl("button");
        backBtn.setAttribute("aria-label", "Previous month");
        setIcon(backBtn, "chevron-left");
        backBtn.addEventListener('click', () => {
            if (this.isVerticalView) {
                // SET FLAG
                this.isProgrammaticScroll = true;

                this.displayedMonth.setMonth(this.displayedMonth.getMonth() - 1, 1);

                const targetMonthId = `cpwn-month-${this.displayedMonth.getFullYear()}-${this.displayedMonth.getMonth()}`;
                const targetEl = this.verticalScrollerEl?.querySelector(`#${targetMonthId}`);

                if (targetEl) {
                    targetEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
                    this.updateMonthTitle();
                    this.updateTodayBtnAriaLabel();

                    // CLEAR FLAG
                    window.setTimeout(() => {
                        this.isProgrammaticScroll = false;
                    }, 500);
                }
            } else {
                this.changeMonth(-1);
            }
        });
        // Store reference and add new event listener for the "Today" button
        const todayBtn = navDiv.createEl('button');
        this.todayBtn = todayBtn;
        setIcon(todayBtn, 'calendar-days');

        // Apply initial style and ARIA label on render
        if (this.isPopupLocked) {
            this.todayBtn.classList.add('cpwn-popup-locked');
        }
        this.updateTodayBtnAriaLabel();

        todayBtn.addEventListener('click', () => {

            this.goToCurrentMonth();

        });

        // Ensure the button style is correct on re-render
        if (this.isPopupLocked) {
            this.todayBtn.classList.add('cpwn-popup-locked');
        }

        const forwardBtn = navDiv.createEl("button");
        forwardBtn.setAttribute("aria-label", "Next month");
        setIcon(forwardBtn, "chevron-right");
        forwardBtn.addEventListener('click', () => {
            if (this.isVerticalView) {
                // SET FLAG
                this.isProgrammaticScroll = true;
                this.displayedMonth.setMonth(this.displayedMonth.getMonth() + 1, 1);

                const targetMonthId = `cpwn-month-${this.displayedMonth.getFullYear()}-${this.displayedMonth.getMonth()}`;
                const targetEl = this.verticalScrollerEl?.querySelector(`#${targetMonthId}`);

                if (targetEl) {
                    targetEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
                    this.updateMonthTitle();
                    this.updateTodayBtnAriaLabel();

                    // CLEAR FLAG
                    window.setTimeout(() => {
                        this.isProgrammaticScroll = false;
                    }, 500);
                }
            } else {
                this.changeMonth(1);
            }
        });

        const collapseBtn = navDiv.createEl("button");
        this.collapseBtn = collapseBtn;
        collapseBtn.setAttribute("aria-label", "Toggle calendar visibility");
        setIcon(this.collapseBtn, 'chevron-down');

        this.collapseBtn.addEventListener('click', () => {
            // This is a manual user action, so reset the "editing" flag.
            this.calendarWasCollapsedForEditing = false;

            // Use the helper to toggle to the opposite of the current state.
            this.toggleCalendar(!this.isCalendarCollapsed);

            // If the result of the toggle is that the calendar is now expanded,
            // dismiss any active keyboard.
            if (!this.isCalendarCollapsed) {
                this.blurActiveInput();
            }
        });

        // --- Calendar Rendering (Vertical or Horizontal) ---
        if (this.isVerticalView) {
            this.renderVerticalCalendar(container);
        } else {
            const tableWrapper = container.createDiv({ cls: "cpwn-calendar-table-wrapper" });
            const table = tableWrapper.createEl("table", { cls: "cpwn-period-calendar-table" });
            this.attachSwipeListeners(tableWrapper, headerDiv);
            const thead = table.createEl('thead');
            this.calendarHeaderRowEl = thead.createEl('tr');

            if (this.plugin.settings.showPWColumn) {
                this.calendarHeaderRowEl.createEl('th', { text: '' });
            }
            if (this.plugin.settings.showWeekNumbers) {
                this.calendarHeaderRowEl.createEl('th', { text: this.plugin.settings.weekNumberColumnLabel });
            }

            const startDayOffset = this.plugin.settings.weekStartDay === 'monday' ? 1 : 0;
            for (let d = 0; d < 7; d++) {
                const dayIndex = (d + startDayOffset) % 7;
                // Note: The highlighting logic has been completely removed from this loop
                this.calendarHeaderRowEl.createEl('th', { text: moment().day(dayIndex).format('ddd').toUpperCase() });
            }

            this.calendarBodyEl = table.createEl("tbody");
            this.renderCalendar();
            window.setTimeout(() => {
                this.addColumnHighlighting(this.calendarHeaderRowEl, this.calendarBodyEl);
            }, 0);

            this.updateDayHeaderHighlight();
        }

        // --- Tabs and Content Panels ---
        const tabWrapper = container.createDiv("cpwn-tabs-content-wrapper");
        const areTabsVisible = Object.values(this.plugin.settings.tabVisibility).some(visible => visible);
        if (!areTabsVisible) {
            tabWrapper.classList.add('cpwn-hidden');
        } else {
            container.addClass("tabs-are-visible");
        }

        const tabHeader = tabWrapper.createDiv("cpwn-note-tab-header");
        const tabContainer = tabHeader.createDiv("cpwn-tab-container");
        const searchWrapper = tabHeader.createDiv("cpwn-search-wrapper");

        const scratchpadSearchContainer = searchWrapper.createDiv({ cls: "cpwn-pm-search-container" });
        const notesSearchContainer = searchWrapper.createDiv({ cls: "cpwn-pm-search-container" });
        const assetsSearchContainer = searchWrapper.createDiv({ cls: "cpwn-pm-search-container" });
        const tasksSearchContainer = searchWrapper.createDiv({ cls: "cpwn-pm-search-container" });
        const dashboardSearchContainer = searchWrapper.createDiv({ cls: "cpwn-pm-search-container" });

        // -- CONTENT PANELS --
        this.scratchWrapperEl = tabWrapper.createDiv({ cls: "cpwn-scratchpad-wrapper" });
        this.renderScratchpadContent();

        this.notesContentEl = tabWrapper.createDiv({ cls: "cpwn-notes-container" });
        this.assetsContentEl = tabWrapper.createDiv({ cls: "cpwn-notes-container" });
        this.tasksContentEl = tabWrapper.createDiv({ cls: "cpwn-tasks-container" });
        this.dashboardContentEl = tabWrapper.createDiv({ cls: "cpwn-pm-tab-content" });

        this.taskRefreshIndicator = tabWrapper.createDiv({ cls: 'cpwn-pm-refresh-indicator' });
        setIcon(this.taskRefreshIndicator, 'arrow-down');

        // Function to handle switching between tabs.
        const switchTabs = (tab) => {

            this.activeTab = tab;
            Object.values(tabElements).forEach(el => el.removeClass("active"));
            if (tabElements[tab]) tabElements[tab].addClass("active");

            // Toggle visibility of content panels and their corresponding search bars.
            this.scratchWrapperEl.style.display = (tab === "scratch") ? "grid" : "none";
            this.notesContentEl.style.display = (tab === "notes") ? "block" : "none";
            this.assetsContentEl.style.display = (tab === "assets") ? "" : "none";
            this.tasksContentEl.style.display = (tab === "tasks") ? "block" : "none";
            this.dashboardContentEl.style.display = (tab === 'dashboard') ? 'block' : 'none';

            scratchpadSearchContainer.style.display = (tab === "scratch") ? "flex" : "none";
            notesSearchContainer.style.display = (tab === "notes") ? "flex" : "none";
            assetsSearchContainer.style.display = (tab === "assets") ? "flex" : "none";
            tasksSearchContainer.style.display = (tab === "tasks") ? "flex" : "none";
            dashboardSearchContainer.style.display = (tab === "dashboard") ? "flex" : "none";

            // Populate the content of the newly activated tab.
            if (tab === "notes") this.populateNotes();
            if (tab === "assets") this.populateAssets();
            if (tab === "tasks") {
                this.populateTasks();
                this.startTodoistTaskAutoRefresh();
            } else {
                this.stopTodoistTaskAutoRefresh();
            }
            if (tab === 'dashboard') {
                // Set the view to the user's default before populating
                if (!this.dashboardViewMode) {
                    this.dashboardViewMode = this.plugin.settings.defaultDashboardView;
                }

                // Reset lastTasksState if switching to tasks view
                if (this.dashboardViewMode === 'tasks') { this.lastTasksState = ''; }

                // Now, always re-render the label and content based on the CURRENT state.
                // This ensures it remembers if you've toggled it.
                this.getTabLabel(tabElements['dashboard'], 'dashboard');
                this.populateDashboard();
            }
        };

        const tabElements = this.setupDraggableTabs(tabContainer, switchTabs);

        // -- SEARCH LOGIC --
        this.scratchpadSearchInputEl = this.setupSearchInput(
            scratchpadSearchContainer,
            'Search scratchpad...',
            [],
            (term) => {
                this.scratchpadSearchTerm = term;
                this.updateScratchpadHighlights();
            }
        );



        const notesPlaceholder = this.notesViewMode === 'pinned' ? 'Filter pinned notes...' : 'Filter recent notes...';
        this.notesSearchInputEl = this.setupSearchInput(notesSearchContainer, notesPlaceholder, ['status:unlinked'], (term) => {
            this.notesSearchTerm = term;
            this.populateNotes();
        });

        // Attach the new tag suggester to the notes search input.
        new TagSuggest(this.app, this.notesSearchInputEl, this);

        const hasUnlinkedAssets = await this.hasUnlinkedAssets();
        const assetsSuggestions = hasUnlinkedAssets ? ['status:unlinked'] : [];
        this.assetsSearchInputEl = this.setupSearchInput(assetsSearchContainer, 'Filter assets...', assetsSuggestions, (term) => {
            this.assetsSearchTerm = term;
            this.populateAssets();
        });

        this.tasksSearchInputEl = this.setupSearchInput(tasksSearchContainer, 'Filter tasks...', [], (term) => {
            this.tasksSearchTerm = term;
            this.populateTasks();
        });

        if (this.canCreateTodoistTasks()) {
            tasksSearchContainer.addClass('cpwn-has-search-action');
            const addTodoistTaskButton = tasksSearchContainer.createEl('button', {
                cls: 'cpwn-search-action-btn cpwn-add-todoist-task-btn'
            });
            const addTodoistTaskIcon = addTodoistTaskButton.createSpan({ cls: 'cpwn-add-todoist-task-icon' });
            setIcon(addTodoistTaskIcon, 'plus');
            if (!addTodoistTaskIcon.querySelector('svg')) {
                addTodoistTaskIcon.setText('+');
            }
            addTodoistTaskButton.setAttribute('aria-label', 'Add Todoist task');
            addTodoistTaskButton.setAttribute('title', 'Add Todoist task');
            addTodoistTaskButton.addEventListener('click', () => this.addTodoistTaskFromTasksTab());
        }

        // Attach the tag suggester to the tasks search input as well.
        new TagSuggest(this.app, this.tasksSearchInputEl, this);

        this.dashboardSearchInputEl = this.setupSearchInput(
            dashboardSearchContainer,
            'Filter widgets...',
            [], // No suggestions needed for widget filtering
            (term) => {
                this.dashboardSearchTerm = term;

                this.populateDashboard(true); // Re-render the dashboard with the filter applied
            }
        );

        this.updateScratchpadSearchCount();


        switchTabs(this.activeTab);

        this.updateAlertHeader();

        this.applyFontSettings();
    }

    parseSearchQuery(query) {
        const tokens = query.trim().split(/\s+/);
        const groups = [];
        let currentGroup = [];
        for (const token of tokens) {
            if (token.toLowerCase() === 'or') {
                if (currentGroup.length > 0) groups.push(currentGroup);
                currentGroup = [];
            } else if (token.toLowerCase() !== 'and') {
                currentGroup.push(token);
            }
        }
        if (currentGroup.length > 0) groups.push(currentGroup);
        return groups; // [[keyword1, keyword2], [keyword3]]
    }

    matchesItem(text, group) {
        return group.every(keyword => text.includes(keyword));
    }

    searchMatches(text, groups) {
        return groups.some(group => this.matchesItem(text, group));
    }

    matchesNote(file, group) {
        // You can include more properties here (title, body, etc)
        return group.every(keyword =>
            file.basename.toLowerCase().includes(keyword)
        );
    }

    searchMatchesNote(file, groups) {
        return groups.some(group => this.matchesNote(file, group));
    }

    /**
     * Creates a 4-step color gradient from a single base RGBA color.
     * @param {string} baseColor - The RGBA color string from settings (e.g., "rgba(74, 144, 226, 1)").
     * @returns {string[]} An array of 4 RGBA color strings with varying opacity.
     */
    createColorGradient(baseColor) {
        // Fallback gradient in case the input color is invalid
        const fallbackGradient = ['#4A271E', '#D35400', '#F39C12', '#FFB74D'];

        if (!baseColor || !baseColor.startsWith('rgba')) {
            return fallbackGradient;
        }

        try {
            const parts = baseColor.match(/(\d+)/g);
            if (!parts || parts.length < 3) {
                return fallbackGradient;
            }
            const [r, g, b] = parts;

            // Return a 4-step gradient by varying the alpha channel
            return [
                `rgba(${r}, ${g}, ${b}, 0.4)`, // Lightest shade for low activity
                `rgba(${r}, ${g}, ${b}, 0.6)`,
                `rgba(${r}, ${g}, ${b}, 0.8)`,
                `rgba(${r}, ${g}, ${b}, 1.0)`  // Full color for high activity
            ];
        } catch (error) {
            console.error("Failed to parse color for gradient:", baseColor, error);
            return fallbackGradient;
        }
    }

    /**
    * Scans all Markdown files in the vault to build a complete map for the dashboard,
    * without ignoring any paths.
    */
    async buildAllCreatedNotesMap(file, action = 'add') {
        // If no file is provided, do a full rebuild (initial load)
        if (!file) {
            this.allCreatedNotesMap.clear();
            const allFiles = this.app.vault.getMarkdownFiles();
            for (const f of allFiles) {
                this._addFileToAllCreatedMap(f);
            }
            return;
        }

        // If a file IS provided, perform a targeted update
        if (action === 'add') {
            this._addFileToAllCreatedMap(file);
        } else if (action === 'remove') {
            this._removeFileFromAllCreatedMap(file);
        }
    }

    _addFileToAllCreatedMap(file) {
        if (!(file instanceof TFile) || !file.path.toLowerCase().endsWith('.md')) return;

        let dateKey;

        if (this.isDailyNote(file)) {
            const m = this.getDailyNoteMomentFromFile(file);
            dateKey = m ? m.format('YYYY-MM-DD') : moment(file.stat.ctime).format('YYYY-MM-DD');
        } else {
            dateKey = moment(file.stat.ctime).format('YYYY-MM-DD');
        }

        if (!this.allCreatedNotesMap.has(dateKey)) {
            this.allCreatedNotesMap.set(dateKey, []);
        }
        this.allCreatedNotesMap.get(dateKey).push(file);
    }

    /*
    _addFileToAllCreatedMap(file) {
        if (!(file instanceof TFile) || !file.path.toLowerCase().endsWith('.md')) return;

        let dateKey;
        if (this.isDailyNote(file)) {
            const fileDate = moment(file.basename, this.plugin.settings.dailyNoteDateFormat, true);
            dateKey = fileDate.isValid() ? fileDate.format('YYYY-MM-DD') : moment(file.stat.ctime).format('YYYY-MM-DD');
        } else {
            dateKey = moment(file.stat.ctime).format('YYYY-MM-DD');
        }

        if (!this.allCreatedNotesMap.has(dateKey)) {
            this.allCreatedNotesMap.set(dateKey, []);
        }
        this.allCreatedNotesMap.get(dateKey).push(file);
    }
        */

    _removeFileFromAllCreatedMap(file) {
        if (!(file instanceof TFile)) return;

        // Since we don't know the date key without calculating it, we have to iterate
        for (const [dateKey, files] of this.allCreatedNotesMap.entries()) {
            const index = files.findIndex(f => f.path === file.path);
            if (index !== -1) {
                files.splice(index, 1);
                if (files.length === 0) {
                    this.allCreatedNotesMap.delete(dateKey);
                }
                break; // Assume file path is unique, so we can stop
            }
        }
    }

    // Helper function to convert priority value to human-readable name
    getPriorityName(priority) {
        switch (priority) {
            case '0': return 'Highest';
            case '1': return 'High';
            case '2': return 'Medium';
            case '3': return '';
            case '4': return 'Low';
            case '5': return 'Lowest';
            default: return 'None';
        }
    }

    /**
     * Processes and aggregates task data for multiple metrics to be displayed on a single chart.
     * This function is the new data engine for all custom chart widgets (except KPI).
     * @param {object} config - The configuration object for the widget, now expecting a 'metrics' array.
     * @param {Array<object>} allTasks - The complete list of task objects.
     * @returns {Promise<object>} An object containing unified labels and multiple datasets.
     */
    async getCustomWidgetData(config, allTasks) {
        const tagFilterString = config.tags || '';

        // ---------------------------------------------------------------------
        // 1. Tag Filtering
        // ---------------------------------------------------------------------
        /*let filteredTasks = allTasks;
        const rawTags = tagFilterString.split(',').map(t => t.trim()).filter(t => t);
        const inclusionTags = rawTags.filter(t => !t.startsWith('-')).map(t => t.replace(/^#/, '').toLowerCase());
        const exclusionTags = rawTags.filter(t => t.startsWith('-')).map(t => t.substring(1).replace(/^#/, '').toLowerCase());

        if (inclusionTags.length > 0) {
            filteredTasks = filteredTasks.filter(task => {
                if (!task.tags || task.tags.length === 0) return false;
                const taskTags = task.tags.map(t => t.replace(/^#/, '').toLowerCase());
                return taskTags.some(t => inclusionTags.includes(t));
            });
        }

        if (exclusionTags.length > 0) {
            filteredTasks = filteredTasks.filter(task => {
                if (!task.tags || task.tags.length === 0) return true;
                const taskTags = task.tags.map(t => t.replace(/^#/, '').toLowerCase());
                return !taskTags.some(t => exclusionTags.includes(t));
            });
        }

        allTasks = filteredTasks;
        */

        // ---------------------------------------------------------------------
        // 1. Tag Filtering
        // ---------------------------------------------------------------------
        let filteredTasks = allTasks;
        const rawTags = tagFilterString.split(',').map(t => t.trim()).filter(t => t);

        // Separate tags into three categories
        const inclusionTags = rawTags.filter(t => !t.startsWith('-') && !t.startsWith('+')).map(t => t.replace('#', '').toLowerCase());
        const exclusionTags = rawTags.filter(t => t.startsWith('-')).map(t => t.substring(1).replace('#', '').toLowerCase());
        const requiredTags = rawTags.filter(t => t.startsWith('+')).map(t => t.substring(1).replace('#', '').toLowerCase());

        // Apply required tags filter (AND logic - all must be present)
        if (requiredTags.length > 0) {
            filteredTasks = filteredTasks.filter(task => {
                if (!task.tags || task.tags.length === 0) return false;
                const taskTags = task.tags.map(t => t.replace('#', '').toLowerCase());
                // Every required tag must be present in the task
                return requiredTags.every(reqTag => taskTags.includes(reqTag));
            });
        }

        // Apply inclusion tags filter (OR logic - at least one must match)
        if (inclusionTags.length > 0) {
            filteredTasks = filteredTasks.filter(task => {
                if (!task.tags || task.tags.length === 0) return false;
                const taskTags = task.tags.map(t => t.replace('#', '').toLowerCase());
                return taskTags.some(t => inclusionTags.includes(t));
            });
        }

        // Apply exclusion tags filter (none should match)
        if (exclusionTags.length > 0) {
            filteredTasks = filteredTasks.filter(task => {
                if (!task.tags || task.tags.length === 0) return true;
                const taskTags = task.tags.map(t => t.replace('#', '').toLowerCase());
                return !taskTags.some(t => exclusionTags.includes(t));
            });
        }

        allTasks = filteredTasks;


        const { metrics, dateRange, groupBy, chartType, tag: filterTag, legend } = config;
        const now = moment();

        // ---------------------------------------------------------------------
        // 2. Determine Date Range
        // ---------------------------------------------------------------------
        let startDate, endDate;
        const lookMode = dateRange?.look || 'back';
        const lookValue = parseInt(dateRange?.value, 10) || 30;
        const lookUnit = dateRange?.unit || 'days';

        if (lookMode.startsWith('all')) {
            const allRelevantDates = allTasks
                .flatMap(t => [t.created?.moment, t.due?.moment, t.done?.moment, t.start?.moment])
                .filter(Boolean)
                .map(d => moment(d));

            startDate = allRelevantDates.length > 0 ? moment.min(allRelevantDates) : now.clone().subtract(30, 'days');
            endDate = allRelevantDates.length > 0 ? moment.max(allRelevantDates) : now.clone();

        } else if (lookMode === 'back') {
            startDate = now.clone().subtract(lookValue, lookUnit).startOf('day');
            endDate = now.clone().endOf('day');
        } else if (lookMode === 'forward') {
            startDate = now.clone().startOf('day');
            endDate = now.clone().add(lookValue, lookUnit).endOf('day');
        } else if (lookMode === 'custom') {
            const forwardValue = parseInt(dateRange.forward?.value, 10) || 0;
            const forwardUnit = dateRange.forward?.unit || 'days';
            startDate = now.clone().subtract(lookValue, lookUnit).startOf('day');
            endDate = now.clone().add(forwardValue, forwardUnit).endOf('day');
        } else if (lookMode === 'fixedStart') {
            const fixedStartDate = moment(dateRange.startDate, 'YYYY-MM-DD');
            startDate = fixedStartDate.isValid() ? fixedStartDate.startOf('day') : now.clone().subtract(30, 'days').startOf('day');

            if (dateRange.endDate === 'forward') {
                const forwardBase = config.lookForwardFrom === 'currentDate' ? now : startDate;
                const forwardValue = parseInt(dateRange.forward.value, 10) || 0;
                const forwardUnit = dateRange.forward.unit || 'days';
                endDate = forwardBase.clone().add(forwardValue, forwardUnit).endOf('day');
            } else {
                endDate = now.clone().endOf('day');
            }
        } else {
            startDate = now.clone().subtract(30, 'days').startOf('day');
            endDate = now.clone().endOf('day');
        }

        // ---------------------------------------------------------------------
        // FIX 1: Auto-Extend Logic (Replaces broken flatMap block)
        // ---------------------------------------------------------------------
        if (chartType === 'cumulative' && lookMode === 'fixedStart' && ['day', 'week', 'month'].includes(groupBy)) {
            let maxDateFound = null;

            // Iterate manually to find max date across all relevant fields
            for (const t of allTasks) {
                const datesToCheck = [t.created?.moment, t.due?.moment, t.done?.moment, t.start?.moment];
                for (const d of datesToCheck) {
                    if (d && d.isValid()) {
                        if (!maxDateFound || d.isAfter(maxDateFound)) {
                            maxDateFound = d.clone();
                        }
                    }
                }
            }

            if (maxDateFound) {
                const lookAheadEnd = maxDateFound.clone().add(2, 'weeks').endOf('day');
                if (lookAheadEnd.isAfter(endDate)) {
                    endDate = lookAheadEnd;
                }
            }
        }

        const allLabels = new Set();
        const datasets = [];

        // ---------------------------------------------------------------------
        // 3. Process Each Metric
        // ---------------------------------------------------------------------
        for (const metricConfig of metrics) {
            const { type: metricType, label, color } = metricConfig;
            const groupedData = new Map();

            // a) Filter tasks based on metric type
            let preFilteredTasks = [];
            switch (metricType) {
                case 'cancelled':
                    preFilteredTasks = allTasks.filter(t => {
                        const isCancelled = t.status.symbol === '-' || t.status.type === 'CANCELLED';
                        return isCancelled;
                    });
                    break;

                case 'completed':
                    preFilteredTasks = allTasks.filter(t => t.isDone && t.created?.moment && t.done?.moment);
                    break;
                case 'created':
                    preFilteredTasks = allTasks.filter(t => t.created?.moment);
                    break;
                case 'open':
                    preFilteredTasks = allTasks.filter(t => {
                        return !t.isDone && t.status.symbol !== 'x' && t.status.symbol !== '-' &&
                            (t.status.type === 'TODO' || t.status.type === 'IN_PROGRESS');
                    });
                    break;
                case 'due':
                    preFilteredTasks = allTasks.filter(t => {
                        const hasDueDate = t.due && t.due.moment;
                        const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                        const isInProgress = t.status && t.status.symbol === '/';
                        // Removed !isOverdue check so the chart shows ALL remaining due tasks
                        return hasDueDate && !isCompleted; // && !isInProgress;
                    });
                    break;
                case 'overdue':
                    preFilteredTasks = allTasks.filter(t => {
                        const hasDueDate = t.due && t.due.moment;
                        const isOverdue = hasDueDate && t.due.moment.isBefore(window.moment(), 'day');
                        const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                        return isOverdue && !isCompleted;
                    });
                    break;
                case 'in-progress':
                    preFilteredTasks = allTasks.filter(t => t.status && t.status.symbol === '/');
                    break;
                case 'someday':
                    preFilteredTasks = allTasks.filter(t => {
                        const hasDueDate = t.due && t.due.moment;
                        const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                        const isCancelled = t.status.symbol === '-' || t.status.type === 'CANCELLED';
                        return !hasDueDate && !isCompleted && !isCancelled;
                    });
                    break;
                case 'by-tag':
                    preFilteredTasks = allTasks.filter(t => t.tags?.some(tag => tag.toLowerCase().includes(filterTag?.toLowerCase())));
                    break;
                default:
                    preFilteredTasks = allTasks;
            }

            // Calculate opening balance for cumulative charts
            let openingBalance = 0;
            if (chartType === 'cumulative') {
                if (metricType === 'created') {
                    openingBalance = preFilteredTasks.filter(t => {
                        const createdMoment = moment(t.created.moment);
                        const isCancelled = t.status?.type === 'CANCELLED';
                        return createdMoment.isBefore(startDate, 'day') && !isCancelled;
                    }).length;
                } else if (metricType === 'completed') {
                    openingBalance = preFilteredTasks.filter(t => {
                        const completedMoment = moment(t.done.moment);
                        return completedMoment.isBefore(startDate, 'day');
                    }).length;
                }
            }

            // b) Apply date range filtering (except for 'someday' or 'all' mode)
            const isDateRelevant = ['completed', 'created', 'due', 'overdue', 'in-progress'].includes(metricType);
            let finalFilteredTasks = preFilteredTasks;

            if (!lookMode.startsWith('all') && isDateRelevant) {
                finalFilteredTasks = preFilteredTasks.filter(task => {
                    let dateToTest = null;
                    switch (metricType) {
                        case 'completed': dateToTest = task.done?.moment; break;
                        case 'created': dateToTest = task.created?.moment; break;
                        case 'due':
                        case 'overdue':
                        case 'in-progress': dateToTest = task.due?.moment; break;
                    }

                    // FIX 3: End-of-Period Logic
                    // Use groupBy in isBetween so tasks due at end of week/month are included
                    return dateToTest && moment(dateToTest).isBetween(startDate, endDate, groupBy, '[]');
                });
            }

            // Handle KPI logic
            if (config.chartType === 'kpi') {
                if (config.kpiPriorities && typeof config.kpiPriorities === 'object') {
                    const activePriorities = Object.keys(config.kpiPriorities).filter(key => config.kpiPriorities[key] === true);
                    if (activePriorities.length > 0) {
                        finalFilteredTasks = finalFilteredTasks.filter(task => activePriorities.includes(String(task.priority)));
                    }
                }
                const totalCount = finalFilteredTasks.length;
                return {
                    datasets: [{ label: label, data: [totalCount], total: totalCount }],
                    labels: [label],
                    legend: [{ label: label, color: color }],
                    filteredTasks: finalFilteredTasks
                };
            }

            // c) Group Data
            if (metricType === 'someday') {
                groupedData.set('Someday', finalFilteredTasks.length);
            } else {
                // Initialize Group Keys
                if (['day', 'week', 'month'].includes(groupBy) && isDateRelevant) {
                    let current = startDate.clone();
                    while (current.isSameOrBefore(endDate, groupBy)) {
                        // FIX 2: Use GGGG for ISO Weeks to prevent year mismatch bugs
                        const formatString = groupBy === 'week' ? 'GGGG-[W]WW' : (groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM');
                        const key = current.format(formatString);
                        groupedData.set(key, 0);
                        current.add(1, groupBy);
                    }
                }

                // Fill Group Data
                for (const task of finalFilteredTasks) {
                    let key;
                    switch (groupBy) {
                        case 'day':
                        case 'week':
                        case 'month':
                            if (isDateRelevant) {
                                let dateField = null;
                                switch (metricType) {
                                    case 'completed': dateField = task.done?.moment; break;
                                    case 'created': dateField = task.created?.moment; break;
                                    case 'due':
                                    case 'overdue':
                                    case 'in-progress': dateField = task.due?.moment; break;
                                }

                                if (dateField) {
                                    const dateMoment = moment(dateField);

                                    // FIX 3: End-of-Period Logic in assignment
                                    if (dateMoment.isBetween(startDate, endDate, groupBy, '[]')) {
                                        // FIX 2: Consistent Formatting
                                        const formatString = groupBy === 'week' ? 'GGGG-[W]WW' : (groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM');
                                        key = dateMoment.format(formatString);
                                    }
                                }
                            }
                            break;
                        case 'tag':
                            if (task.tags?.length) key = task.tags[0].replace(/^#/, '');
                            break;
                        case 'priority':
                            key = this.getPriorityName(task.priority);
                            break;
                    }
                    if (key) {
                        groupedData.set(key, (groupedData.get(key) || 0) + 1);
                    }
                }
            }

            groupedData.forEach((_, label) => allLabels.add(label));
            datasets.push({
                label,
                color,
                dataMap: groupedData,
                openingBalance: openingBalance || 0
            });
        }

        // Ensure allLabels covers the full range (for empty weeks/days)
        if (chartType === 'cumulative' && lookMode === 'fixedStart' && ['day', 'week', 'month'].includes(groupBy)) {
            let current = startDate.clone();
            while (current.isSameOrBefore(endDate, groupBy)) {
                const formatString = groupBy === 'week' ? 'GGGG-[W]WW' : (groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM');
                const key = current.format(formatString);
                allLabels.add(key);
                current.add(1, groupBy);
            }
        }

        // ---------------------------------------------------------------------
        // 4. Unify Datasets
        // ---------------------------------------------------------------------
        const sortedLabels = Array.from(allLabels).sort();
        const formattedDatasets = datasets.map(ds => {
            return {
                label: ds.label,
                color: ds.color,
                data: sortedLabels.map(label => ds.dataMap.get(label) || 0)
            };
        });

        if (chartType === 'cumulative') {
            formattedDatasets.forEach((ds, index) => {
                let cumulativeTotal = datasets[index]?.openingBalance || 0;
                ds.data = ds.data.map(value => {
                    cumulativeTotal += value;
                    return cumulativeTotal;
                });
            });
        }

        // ---------------------------------------------------------------------
        // 5. Projected Line (Cumulative Only)
        // ---------------------------------------------------------------------
        if (chartType === 'cumulative' && config.projection?.show) {
            const completedDataset = formattedDatasets.find(ds => ds.label === 'Completed');

            if (completedDataset) {
                // Determine Due Data using consistent logic
                const dueTasks = allTasks.filter(t => {
                    const hasDueDate = t.due && t.due.moment;
                    const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                    const isInProgress = t.status && t.status.symbol === '/';
                    // Removed overdue check to be consistent with main "Due" line
                    return hasDueDate && !isCompleted; // && !isInProgress;
                });

                const dueGroupedData = new Map();
                for (const task of dueTasks) {
                    const dateMoment = moment(task.due.moment);
                    if (dateMoment.isBetween(startDate, endDate, groupBy, '[]')) {
                        const formatString = groupBy === 'week' ? 'GGGG-[W]WW' : (groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM');
                        const key = dateMoment.format(formatString);
                        dueGroupedData.set(key, (dueGroupedData.get(key) || 0) + 1);
                    }
                }

                let cumulativeDueTotal = 0;
                const dueData = sortedLabels.map(label => {
                    cumulativeDueTotal += dueGroupedData.get(label) || 0;
                    return cumulativeDueTotal;
                });

                const dueDataset = formattedDatasets.find((ds) => ds.label === "Due");
                if (dueDataset) {
                    dueDataset.data = dueData;
                }

                // Projection = Completed + Remaining Due
                const projectedData = completedDataset.data.map((completedValue, index) => {
                    const due = dueData[index] || 0;
                    return completedValue + due;
                });

                const projectionConfig = config.projection || {};
                formattedDatasets.push({
                    label: projectionConfig.label || 'Projected',
                    color: projectionConfig.color || 'rgba(128, 128, 128, 0.7)',
                    data: projectedData,
                    borderColor: projectionConfig.color || 'rgba(128, 128, 128, 0.7)',
                    borderDash: [5, 5],
                    pointRadius: 0,
                    tension: 0.1,
                    backgroundColor: 'transparent'
                });
            }
        }

        const legendData = formattedDatasets.map(ds => ({
            label: ds.label,
            color: ds.color
        }));

        // Handle Line Chart clipping logic (unchanged)
        if (chartType === 'line' && lookMode.startsWith('all')) {
            let firstNonZeroIndex = -1;
            let lastNonZeroIndex = -1;

            for (let i = 0; i < sortedLabels.length; i++) {
                if (formattedDatasets.some(ds => ds.data[i] > 0)) {
                    if (firstNonZeroIndex === -1) firstNonZeroIndex = i;
                    lastNonZeroIndex = i;
                }
            }

            if (firstNonZeroIndex !== -1) {
                const bufferSize = groupBy === 'day' ? 14 : (groupBy === 'week' ? 2 : 1);
                const startIndex = Math.max(0, firstNonZeroIndex - bufferSize);
                const extendBeyondData = Math.max(0, bufferSize - (sortedLabels.length - 1 - lastNonZeroIndex));

                let trimmedLabels = sortedLabels.slice(startIndex);
                let trimmedDatasets = formattedDatasets.map(ds => ({ ...ds, data: ds.data.slice(startIndex) }));

                if (extendBeyondData > 0) {
                    const lastLabel = sortedLabels[sortedLabels.length - 1];
                    const lastDate = moment(lastLabel, groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-[W]WW');
                    for (let i = 1; i <= extendBeyondData; i++) {
                        const newDate = lastDate.clone().add(i, groupBy);
                        const newLabel = newDate.format(groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-[W]WW');
                        trimmedLabels.push(newLabel);
                        trimmedDatasets.forEach(ds => ds.data.push(0));
                    }
                }
                return { datasets: trimmedDatasets, labels: trimmedLabels, legend: legendData, dateRange: { startDate, endDate } };
            }
        }

        return {
            datasets: formattedDatasets,
            labels: sortedLabels,
            legend: legendData,
            dateRange: { startDate, endDate }
        };
    }

    // Helper to determine if a widget part (title or chevron) should be shown
    shouldShowWidgetPart({
        part,
        config = {},
        isFileCreation = false,
        pluginSettings
    }) {
        // Determine per-widget override property name
        const overrideKey =
            part === 'title' ? 'overrideShowTitle' : 'overrideShowChevron';

        // Determine global setting key
        const globalKey =
            isFileCreation
                ? (part === 'title' ? 'showFileCreationWidgetTitles' : 'showFileCreationWidgetChevrons')
                : (part === 'title' ? 'showTaskWidgetTitles' : 'showTaskWidgetChevrons');

        if (typeof config[overrideKey] === 'boolean') {
            return config[overrideKey];
        }
        return pluginSettings[globalKey];
    }

    /**
     * Renders a single, user-configured statistics widget in the dashboard.
     * @param {HTMLElement} parentGrid - The flexbox container for all widgets.
     * @param {object} config - The configuration object for this specific widget.
     * @param {Array<object>} allTasks - The complete list of task objects.
     */
    async renderCustomStatsWidget(parentGrid, config, allTasks) {
        // --- This function now only creates the container and calls the real renderer ---
        const sizeClass = `cpwn-pm-widget-${config.size || 'medium'}`;
        const widgetContainer = parentGrid.createDiv({ cls: `cpwn-pm-widget-container ${sizeClass}` });
        widgetContainer.setAttribute('data-widget-key', config.widgetKey);
        widgetContainer.id = `cpwn-widget-${config.widgetKey}`;

        // Call a new helper function to do the actual work.
        // This creates a new, clean scope for each widget.
        await this._renderIndividualWidget(widgetContainer, config, allTasks);
    }

    async _renderIndividualWidget(widgetContainer, config, allTasks) {
        // const sizeClass = `cpwn-pm-widget-${config.size || 'medium'}`;
        // widgetContainer.setAttribute('data-widget-key', config.widgetKey);

        let showTitle;
        if (typeof config.overrideShowTitle === 'boolean') {
            showTitle = config.overrideShowTitle;

        } else if (typeof this.plugin.settings.showTaskWidgetTitles === 'boolean') {
            showTitle = this.plugin.settings.showTaskWidgetTitles;

        } else {
            showTitle = true; // default fallback
        }

        let showChevron;
        if (typeof config.overrideShowChevron === 'boolean') {
            showChevron = config.overrideShowChevron;

        } else if (typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean') {
            showChevron = this.plugin.settings.showTaskWidgetChevrons;
        } else {
            showChevron = true; // default fallback
        }

        // Check the initial collapsed state.
        const isCollapsed = this.plugin.settings.collapsedWidgets[config.widgetKey] || false;
        if (isCollapsed) {
            widgetContainer.addClass('collapsed');
        }

        const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
        let toggleIcon = '';

        if (showChevron) {
            toggleIcon = header.createDiv({ cls: 'cpwn-widget-toggle-icon' });
        }

        if (!this.plugin.settings.collapsedWidgets) {
            this.plugin.settings.collapsedWidgets = {};
        }

        if (showChevron) {
            setIcon(toggleIcon, 'chevron-down');

        }
        /*
                if (showChevron) {
                    setIcon(toggleIcon, isCollapsed ? 'chevron-right' : 'chevron-down');
                }
        */
        if (showTitle) {
            let title = config.widgetName;
            if (config.appendTimePeriod !== false) {
                const lookMode = config.dateRange?.look;
                if (lookMode === 'back' || lookMode === 'forward' || lookMode === 'custom') {
                    const backText = config.dateRange.value ? `${config.dateRange.value} ${config.dateRange.unit}` : '';
                    const fwdText = (lookMode === 'custom' && config.dateRange.forward?.value) ? `${config.dateRange.forward.value} ${config.dateRange.forward.unit}` : '';
                    const rangeText = [backText, fwdText].filter(Boolean).join(' & ');
                    if (rangeText) title = `${config.widgetName} (${rangeText})`;
                } else if (lookMode === 'fixedStart' && config.dateRange.startDate) {
                    title = `${config.widgetName} (Since ${config.dateRange.startDate})`;
                }
            }
            //header.createDiv({ cls: 'cpwn-widget-title' }).setText(title);          
            header.createEl('h3', { text: title });
        }

        const contentWrapper = widgetContainer.createDiv({ cls: 'cpwn-widget-content' });

        header.addEventListener('click', async () => {
            const isCurrentlyCollapsed = widgetContainer.classList.toggle('collapsed');
            this.plugin.settings.collapsedWidgets[config.widgetKey] = isCurrentlyCollapsed;
            await this.plugin.saveSettings(); // Save the settings

            if (showChevron && toggleIcon) {
                setIcon(toggleIcon, 'chevron-down');
                //setIcon(toggleIcon, isCurrentlyCollapsed ? 'chevron-right' : 'chevron-down');

            }
            if (config.chartType === 'kpi') {
                const kpiWrapper = widgetContainer.querySelector('.cpwn-pm-kpi-wrapper');
                if (kpiWrapper) {
                    kpiWrapper.style.display = isCurrentlyCollapsed ? 'none' : '';
                }
            }
        });

        let chartData = await this.getCustomWidgetData(config, allTasks);
        const chartArea = contentWrapper.createDiv({ cls: 'cpwn-pm-chart-area' });
        const renderer = new CssChartRenderer(chartArea);
        const legendlessConfig = config.legend;


        switch (config.chartType) {
            case 'line':
            case 'cumulative':
                renderer.renderLineChart(chartData.datasets, chartData.labels, config, legendlessConfig, chartData.rawData, chartData.dateRange);
                break;
            case 'bar':
                renderer.renderBarChart(chartData, config);
                break;
            case 'radar':
                renderer.renderRadarChart(chartData.datasets, chartData.labels, config, legendlessConfig);
                break;
            case 'pie':
            case 'doughnut':
                const pieData = chartData.datasets.map(ds => ({ label: ds.label, value: ds.data.reduce((a, b) => a + b, 0), color: ds.color }));
                renderer.renderPieChart(pieData, config.chartType, null, legendlessConfig, chartData.datasets);
                break;
            case 'kpi':
                const kpiWrapper = contentWrapper.createDiv({ cls: 'cpwn-pm-kpi-wrapper' });

                if (config.kpiIcon) {

                    const iconWrapper = kpiWrapper.createDiv({ cls: 'cpwn-pm-kpi-icon' });

                    const iconToRender = config.kpiIconOverride || config.kpiIcon;
                    if (iconToRender) {
                        setIcon(iconWrapper, iconToRender);
                    }
                    if (config.kpiIconColor) {
                        const svg = iconWrapper.querySelector('svg');
                        if (svg) {
                            svg.style.color = config.kpiIconColor;

                        }
                    }
                }

                const totalCount = chartData.datasets[0]?.data?.reduce((sum, value) => sum + value, 0) || 0;
                const kpiValueEl = kpiWrapper.createDiv({
                    text: totalCount.toString(),
                    cls: 'cpwn-pm-kpi-value'
                });

                // Store the original opacity from the configured color
                let originalOpacity = 1;

                if (config?.metrics && config.metrics[0] && config.metrics[0].color) {
                    const colorString = config.metrics[0].color;
                    kpiValueEl.style.color = colorString;

                    // Extract opacity from rgba if present
                    const rgbaMatch = colorString.match(/rgba?\([^)]+,\s*([\d.]+)\)/);
                    if (rgbaMatch) {
                        originalOpacity = parseFloat(rgbaMatch[1]);
                    }
                }

                // Make it look interactive
                kpiValueEl.classList.add('cpwn-clickable');
                let showPopupTimeout = null; // Store the timeout reference

                // Add hover opacity effect
                kpiValueEl.addEventListener('mouseenter', async (e) => {

                    // Reduce opacity by multiplying by 0.7 (30% dimmer)
                    const hoverOpacity = originalOpacity * 0.7;
                    //kpiValueEl.style.opacity = hoverOpacity.toString();

                    kpiValueEl.classList.add('cpwn-hover-fade');
                    kpiValueEl.style.setProperty('--hover-opacity', hoverOpacity.toString());

                    e.stopPropagation();

                    const dataByType = {
                        tasks: chartData.filteredTasks
                    };

                    // Clear any existing timeout first
                    if (showPopupTimeout) {
                        window.clearTimeout(showPopupTimeout);
                    }

                    showPopupTimeout = window.setTimeout(() => {
                        this.showFilePopup(kpiValueEl, dataByType, config.widgetName, this.app.isMobile);
                    }, this.plugin.settings.otherNoteHoverDelay); // Slight delay to prevent flicker
                });

                kpiValueEl.addEventListener('mouseleave', () => {
                    // Restore original opacity from configured color
                    kpiValueEl.style.opacity = originalOpacity.toString();

                    if (showPopupTimeout) {
                        window.clearTimeout(showPopupTimeout);
                        showPopupTimeout = null;
                    }

                    this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), this.plugin.settings.popupHideDelay);
                });

                return;
            default:
                contentWrapper.setText(`Unknown chart type: ${config.chartType}`);
                return;
        }

        if (!['kpi', 'pie', 'doughnut', 'radar'].includes(config.chartType) && (config.axisLabels?.x || config.axisLabels?.y)) {
            const chartContainerEl = contentWrapper.querySelector('.cpwn-pm-css-chart-container');
            if (chartContainerEl && config.axisLabels.y) {
                chartContainerEl.createDiv({ cls: 'cpwn-pm-axis-label y-axis', text: config.axisLabels.y });
            }
        }

        const footerArea = contentWrapper.createDiv({ cls: 'cpwn-pm-chart-footer' });
        if (!['kpi', 'pie', 'doughnut', 'radar'].includes(config.chartType) && config.axisLabels?.x) {
            footerArea.createDiv({ cls: 'cpwn-pm-axis-label-footer', text: config.axisLabels.x });
        }

    }

    async getTasksForMetric(metricType, config, allTasks) {
        const now = window.moment();
        let filtered = [];

        switch (metricType) {
            case 'overdue':
                filtered = allTasks.filter(t => {
                    const hasDueDate = t.due && t.due.moment;
                    const isOverdue = hasDueDate && t.due.moment.isBefore(now, 'day');
                    const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                    return isOverdue && !isCompleted;
                });
                break;

            case 'due':
                filtered = allTasks.filter(t => {
                    const hasDueDate = t.due && t.due.moment;
                    const isOverdue = hasDueDate && t.due.moment.isBefore(now, 'day');
                    const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                    const isInProgress = t.status && t.status.symbol === '/';

                    if (!hasDueDate || isOverdue || isCompleted || isInProgress) return false;

                    // Apply date range if configured
                    if (config.dateRange && config.dateRange.look !== 'all') {
                        const lookValue = parseInt(config.dateRange.value, 10) || 30;
                        const lookUnit = config.dateRange.unit || 'days';

                        let startDate, endDate;
                        if (config.dateRange.look === 'back') {
                            startDate = now.clone().subtract(lookValue, lookUnit).startOf('day');
                            endDate = now.clone().endOf('day');
                        } else if (config.dateRange.look === 'forward') {
                            startDate = now.clone().startOf('day');
                            endDate = now.clone().add(lookValue, lookUnit).endOf('day');
                        }

                        if (startDate && endDate) {
                            return t.due.moment.isBetween(startDate, endDate, null, '[]');
                        }
                    }

                    return true;
                });
                break;

            case 'in-progress':
                filtered = allTasks.filter(t => {
                    if (!t.status || t.status.symbol !== '/') return false;

                    if (config.dateRange && config.dateRange.look !== 'all' && t.due && t.due.moment) {
                        const lookValue = parseInt(config.dateRange.value, 10) || 30;
                        const lookUnit = config.dateRange.unit || 'days';

                        let startDate, endDate;
                        if (config.dateRange.look === 'back') {
                            startDate = now.clone().subtract(lookValue, lookUnit).startOf('day');
                            endDate = now.clone().endOf('day');
                        } else if (config.dateRange.look === 'forward') {
                            startDate = now.clone().startOf('day');
                            endDate = now.clone().add(lookValue, lookUnit).endOf('day');
                        }

                        if (startDate && endDate) {
                            return t.due.moment.isBetween(startDate, endDate, null, '[]');
                        }
                    }

                    return true;
                });
                break;

            case 'someday':
                filtered = allTasks.filter(t => {
                    const hasDueDate = t.due && t.due.moment;
                    const isCompleted = t.status && (t.status.type === 'DONE' || t.status.symbol === 'x');
                    return !hasDueDate && !isCompleted;
                });
                break;

            case 'completed':
                filtered = allTasks.filter(t => t.isDone);
                break;

            default:
                filtered = allTasks;
        }

        return filtered;
    }


    /**
     * Aggregates tasks by date for use in line charts.
     * @param {Array} tasks - The list of tasks to process.
     * @param {string} dateField - The date property to use ('createdDate' or 'completionDate').
     * @param {number} days - The number of days to look back.
     * @returns {Map<string, number>} A map of date strings to task counts.
     */
    aggregateByDate(tasks, dateField, days) {
        const counts = new Map();
        const startDate = moment().subtract(days - 1, 'days').startOf('day');

        for (const task of tasks) {
            const taskDate = task[dateField];
            if (taskDate) {
                const dateMoment = moment(taskDate);
                if (dateMoment.isSameOrAfter(startDate)) {
                    const dateKey = dateMoment.format('YYYY-MM-DD');
                    counts.set(dateKey, (counts.get(dateKey) || 0) + 1);
                }
            }
        }
        return counts;
    }

    /**
     * Aggregates tasks by tag for use in bar charts.
     * @param {Array} tasks - The list of tasks to process.
     * @param {number} days - The number of days to look back for task creation.
     * @returns {Map<string, number>} A map of tag names to task counts.
     */
    aggregateByTag(tasks, days) {
        const tagStats = new Map();
        const startDate = moment().subtract(days - 1, 'days').startOf('day');

        for (const task of tasks) {
            if (!task.tags || task.tags.length === 0) continue;
            if (!task.createdDate || moment(task.createdDate).isBefore(startDate)) continue;

            for (const tag of task.tags) {
                const cleanTag = tag.startsWith('#') ? tag.substring(1) : tag;
                tagStats.set(cleanTag, (tagStats.get(cleanTag) || 0) + 1);
            }
        }
        return tagStats;
    }

    /**
     * Aggregates tasks by their status for use in pie/doughnut charts.
     * @param {Array} tasks - The list of tasks to process.
     * @param {number} days - The number of days to look back.
     * @returns {object} An object with counts for each status.
     */
    aggregateByStatus(tasks, days) {
        const statusCounts = {
            Completed: 0,
            Cancelled: 0,
            InProgress: 0,
            Open: 0
        };
        const startDate = moment().subtract(days - 1, 'days').startOf('day');

        for (const task of tasks) {
            if (!task.createdDate || moment(task.createdDate).isBefore(startDate)) continue;

            switch (task.status) {
                case 'x':
                    statusCounts.Completed++;
                    break;
                case '-':
                    statusCounts.Cancelled++;
                    break;
                case '/':
                    statusCounts.InProgress++;
                    break;
                default:
                    statusCounts.Open++;
                    break;
            }
        }
        return statusCounts;
    }

    /**
     * Returns a color for a given tag.
     * This is a placeholder and can be expanded with more sophisticated color generation.
     * @param {string} tag - The tag name.
     * @returns {string} A CSS color string.
     */
    getTagColor(tag) {
        // A simple hashing function to get a color
        let hash = 0;
        for (let i = 0; i < tag.length; i++) {
            hash = tag.charCodeAt(i) + ((hash << 5) - hash);
        }
        const c = (hash & 0x00FFFFFF).toString(16).toUpperCase();
        return "#" + "00000".substring(0, 6 - c.length) + c;
    }


    filterTasksForWidget(tasks, filterConfig) {
        const now = moment();
        let filtered = [...tasks];

        // --- 1. Task Status Filter (Apply this first) ---
        if (filterConfig.taskStatus && filterConfig.taskStatus !== 'all') {
            filtered = filtered.filter(task => {
                const status = (task.status || '').toLowerCase();
                switch (filterConfig.taskStatus) {
                    case 'completed':
                        return status === 'x';
                    case 'incomplete':
                        // Incomplete means not completed and not cancelled
                        return status !== 'x' && status !== '-';
                    case 'overdue':
                        // Overdue means it has a due date in the past and is not completed
                        return task.dueDate && moment(task.dueDate).isBefore(now, 'day') && status !== 'x';
                    default:
                        return true;
                }
            });
        }

        // --- 2. Date Range Filter (Now uses the correct date) ---
        if (filterConfig.dateRange) {
            let start, end;
            switch (filterConfig.dateRange) {
                case 'past7days':
                    start = now.clone().subtract(6, 'days').startOf('day');
                    end = now.clone().endOf('day');
                    break;
                case 'thisMonth':
                    start = now.clone().startOf('month');
                    end = now.clone().endOf('month');
                    break;
                case 'past30days':
                    start = now.clone().subtract(29, 'days').startOf('day');
                    end = now.clone().endOf('day');
                    break;
            }

            if (start && end) {
                filtered = filtered.filter(task => {
                    // Use completionDate for completed tasks, otherwise use dueDate.
                    const dateToTest = (filterConfig.taskStatus === 'completed')
                        ? task.completionDate
                        : task.dueDate;

                    return dateToTest && moment(dateToTest).isBetween(start, end, null, '[]');
                });
            }
        }

        // --- 3. Tag and Folder Filters (No changes needed here) ---
        const filterTags = filterConfig.tags || [];
        if (filterTags.length > 0) {
            filtered = filtered.filter(task => {
                if (!task.tags) return false;
                const taskTags = task.tags.map(t => t.replace(/^#/, ''));
                return filterTags.some(ft => taskTags.includes(ft));
            });
        }

        const filterFolders = filterConfig.folders || [];
        if (filterFolders.length > 0) {
            filtered = filtered.filter(task => {
                if (!task.file) return false;
                return filterFolders.some(folder => task.file.path.startsWith(folder));
            });
        }

        return filtered;
    }

    // Renders a simple statistic card showing the count of tasks.
    renderStatCard(container, tasks, config) {
        container.empty();
        const count = tasks.length;
        const card = container.createDiv({ cls: 'cpwn-pm-stat-card' });
        card.createDiv({ cls: 'cpwn-pm-stat-card-value', text: count.toString() });
        card.createDiv({ cls: 'cpwn-pm-stat-card-label', text: config.widgetName });
    }

    // Main function to populate the dashboard based on the selected view mode.
    async populateDashboard(forceRefresh = false) {
        await this.checkDateConsistency();

        if (!this.dashboardContentEl) return;

        // 1. Always get the latest data first.
        await this.buildAllTasksList();

        if (this.dashboardViewMode === 'tasks') {

            // Only check cache if this is NOT a forced refresh
            if (!forceRefresh) {
                const stableTasks = this.allTasks.map(task => ({
                    path: task.path,
                    description: task.description,
                    status: task.status.type,
                    due: task.due?.moment?.toISOString(),
                    done: task.done?.moment?.toISOString(),
                }));

                stableTasks.sort((a, b) => {
                    if (a.path < b.path) return -1;
                    if (a.path > b.path) return 1;
                    if (a.description < b.description) return -1;
                    if (a.description > b.description) return 1;
                    return 0;
                });

                const currentState = JSON.stringify(stableTasks);
                if (currentState === this.lastTasksState) {
                    //console.log("No changes in task data detected. Skipping dashboard refresh.");

                    return; // Exit if task data hasn't changed
                }
                this.lastTasksState = currentState;
            }

            // Now render
            this.dashboardContentEl.empty();
            const widgetGrid = this.dashboardContentEl.createDiv({ cls: 'cpwn-pm-dashboard-grid' });
            await this.populateTasksDashboard(widgetGrid);

        } else {
            // Same pattern for creation dashboard
            this.dashboardContentEl.empty();
            const widgetGrid = this.dashboardContentEl.createDiv({ cls: 'cpwn-pm-dashboard-grid' });
            await this.populateCreationDashboard(widgetGrid);
        }
    }

    async countMatchesForHeatmap(file, config, widgetKey, index) {
        // Resolve full config from settings
        let fullConfig = config;
        let idx = index;
        if (widgetKey && widgetKey.startsWith("custom-")) {
            const fromKey = parseInt(widgetKey.split("-")[1], 10);
            if (!Number.isNaN(fromKey)) idx = fromKey;
        }
        if (typeof idx === "number") {
            const stored = this.plugin.settings.customHeatmaps[idx];
            if (stored) fullConfig = stored;
        }

        const filters = fullConfig.filters || [];
        const logic = (fullConfig.logic || "OR").toUpperCase();

        if (filters.length === 0) return 1;

        // --- 1. Prepare Metadata Cache ---
        const cache = this.app.metadataCache.getFileCache(file);
        const fileTags = new Set();

        if (cache) {
            // Frontmatter tags
            const fmTags = cache.frontmatter?.tags;
            if (Array.isArray(fmTags)) {
                fmTags.forEach(t => fileTags.add("#" + t.toString().replace(/^#/, "")));
            } else if (typeof fmTags === "string") {
                fmTags.split(",").forEach(t => fileTags.add("#" + t.trim().replace(/^#/, "")));
            }
            // Inline tags from cache
            if (cache.tags) {
                cache.tags.forEach(t => fileTags.add(t.tag));
            }
        }

        // Helper to lazily read file content
        let content = null;
        const getContent = async () => {
            if (content === null) content = await this.app.vault.read(file);
            return content;
        };

        let totalMatches = 0;

        // --- 2. Iterate Filters ---
        for (const filter of filters) {
            let filterCount = 0;

            if (filter.type === "tag" && filter.value) {
                const searchTag = filter.value.startsWith("#") ? filter.value : "#" + filter.value;

                // A. Check Metadata (Properties)
                // If present in cache, we know we have at least 1 match.
                const cacheCount = fileTags.has(searchTag) ? 1 : 0;

                // B. Check Regex (Inline Content)
                // This catches multiple occurrences in the body (e.g. 3x #WXS-Restart)
                let regexCount = 0;
                const text = await getContent();
                const escaped = searchTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const re = new RegExp(escaped + "(?![\\w-])", "g");
                const matches = text.match(re);
                if (matches) regexCount = matches.length;

                // C. Take the HIGHEST count
                // This ensures 3 inline tags count as 3, but 1 property tag still counts as 1.
                filterCount = Math.max(cacheCount, regexCount);

            } else if (filter.type === "regex" && filter.value) {
                const text = await getContent();
                const re = new RegExp(filter.value, filter.flags || "g");
                const matches = text.match(re);
                if (matches) filterCount = matches.length;
            }

            totalMatches += filterCount;
        }

        // --- 3. Handle AND Logic ---
        if (logic === "AND") {
            // For AND, ensure EVERY filter returned at least 1 match
            // (We re-run checks briefly or track boolean success above, but iterating works reliably)
            const allPresent = await Promise.all(filters.map(async (filter) => {
                if (filter.type === "path" || filter.type === "folder") return true; // these passed already

                if (filter.type === "tag" && filter.value) {
                    const searchTag = filter.value.startsWith("#") ? filter.value : "#" + filter.value;
                    if (fileTags.has(searchTag)) return true;

                    const text = await getContent();
                    const escaped = searchTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                    const re = new RegExp(escaped + "(?![\\w-])", "g");
                    return re.test(text);
                }

                if (filter.type === "regex" && filter.value) {
                    const text = await getContent();
                    const re = new RegExp(filter.value, filter.flags || "g");
                    return re.test(text);
                }
                return true;
            }));

            if (!allPresent.every(Boolean)) return 0;
        }

        return totalMatches > 0 ? totalMatches : 1;
    }

    /**
    * Renders a single custom heatmap.
    * UPDATED: Accepts modifiedFile and passes it to the widget.
    */
    async renderSingleHeatmap(widgetGrid, heatmapConfig, index, widgetKey, modifiedFile = null) {
        // 1. Find or create container
        const widgetContainerId = `cpwn-creation-widget-custom-${index}`;
        let widgetContainer = widgetGrid.querySelector(`#${widgetContainerId}`);

        if (!widgetContainer) {
            widgetContainer = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium' });
            widgetContainer.id = widgetContainerId;
        } else {
            widgetContainer.style.display = '';
        }

        // 2. Gather Files
        const allFiles = this.app.vault.getFiles();
        const filteredFiles = allFiles.filter(file => this._matchesHeatmapRule(file, heatmapConfig));

        // 3. Build Data Map
        const customMap = new Map();

        for (const file of filteredFiles) {
            let dateKey = null;

            // Existing dateSource logic
            if (heatmapConfig.dateSource === "dateFromTitle") {
                const userDateFormats = this.plugin.settings.customDateFormats
                    ? this.plugin.settings.customDateFormats.split(",").map(f => f.trim())
                    : ["YYYY-MM-DD", "DD-MM-YYYY"];
                const dateRegex = /(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})/;
                const match = file.basename.match(dateRegex);
                if (match) {
                    const dateMoment = moment(match[0], userDateFormats, false);
                    if (dateMoment.isValid()) {
                        dateKey = dateMoment.format("YYYY-MM-DD");
                    }
                }
            }

            if (!dateKey) {
                dateKey = moment(file.stat.ctime).format("YYYY-MM-DD");
            }
            if (!dateKey) continue;

            // NEW: count pattern/tag hits in this file
            const matchCount = await this.countMatchesForHeatmap(
                file,
                heatmapConfig,
                widgetKey,
                index
            );

            /* Debugging output
            if (heatmapConfig.name === "GOL WXS Restarts") {
                console.log(`Heatmap Name: ${heatmapConfig.name} | File: ${file.path} | Matches: ${matchCount}`);
            }
            */

            if (matchCount <= 0) continue;

            if (!customMap.has(dateKey)) customMap.set(dateKey, []);
            const arr = customMap.get(dateKey);
            for (let i = 0; i < matchCount; i++) arr.push(file);
        }

        // 4. Render Widget
        if (customMap.size > 0) {
            const color = heatmapConfig.color || 'rgba(74, 144, 226, 1)';
            const gradient = this.createColorGradient(color);
            const monthsBack = heatmapConfig.monthsBack ?? 11;
            const monthsForward = heatmapConfig.monthsForward ?? 0;
            const startDate = moment().subtract(monthsBack, 'months').startOf('month');
            const endDate = moment().add(monthsForward, 'months').endOf('month');

            const widgetKey = `custom-${index}`;

            // CRITICAL: Pass modifiedFile and dateSource in options
            await this.populateSingleHeatmapWidget(
                widgetContainer,
                heatmapConfig.name,
                customMap,
                gradient,
                {
                    startDate,
                    endDate,
                    modifiedFile,
                    dateSource: heatmapConfig.dateSource
                },
                widgetKey
            );

        } else {
            this.renderEmptyHeatmapWidget(widgetContainer, heatmapConfig.name);
        }
    }


    /**
     * The main orchestrator that handles AND/OR logic and calls the debug logger.
     */
    _matchesHeatmapRule(file, config) {
        // If debug is on, start a collapsible group for this file.
        if (config.debug) {
            console.groupCollapsed(`Checking File: "${file.path}"`);
        }

        const logic = config.logic || 'AND';
        const filters = config.filters || [];
        let finalMatch;

        if (logic === 'AND') {
            finalMatch = filters.every(rule => this._evaluateSingleRule(file, rule, config.debug));
        } else {
            finalMatch = filters.some(rule => this._evaluateSingleRule(file, rule, config.debug));
        }

        // Close the debug group for this file.
        if (config.debug) {
            console.log(`%cFinal Result: ${finalMatch ? 'MATCH' : 'NO MATCH'} (Logic: ${logic})`, `font-weight: bold; color: ${finalMatch ? 'green' : 'red'};`);
            console.groupEnd();
        }

        return finalMatch;
    }

    /**
     * The new, powerful filtering engine that evaluates a single file against a single rule.
     */
    _evaluateSingleRule(file, rule, isDebug) {
        // Provide default operator for backward compatibility
        const { type, operator = 'contains', value } = rule;
        let match = false;
        let reason = 'Rule did not match.';

        if (!value || value.trim() === '') {
            if (isDebug) console.log(`- Rule (${type}): SKIPPED (No value provided)`);
            return false;
        }

        // --- 1. Get the target value from the file to be tested ---
        let target;
        switch (type) {
            case 'filename':
                target = file.name;
                break;
            case 'filepath':
                target = file.path;
                break;
            case 'filetype':
                target = file.extension;
                break;
            case 'tag':
                const fileCache = this.app.metadataCache.getFileCache(file);
                const bodyTags = (fileCache?.tags || []).map(t => t.tag.substring(1).toLowerCase());
                const fm = fileCache?.frontmatter;
                const fmTags = fm ? [].concat(fm.tags || [], fm.tag || []).map(String).map(t => t.toLowerCase()) : [];
                target = [...new Set([...bodyTags, ...fmTags])]; // An array of unique tags
                break;
            default:
                if (isDebug) console.log(`- Rule (${type}): FAIL. Reason: Unknown filter type.`);
                return false;
        }

        // --- 2. Evaluate the rule based on the operator ---
        try {
            const lowerCaseValue = value.toLowerCase().replace(/^#/, ''); // Clean filter value
            let baseResult = false;

            // The logic for string-based types (filename, filepath, filetype)
            if (typeof target === 'string') {
                const lowerCaseTarget = target.toLowerCase();
                switch (operator) {
                    case 'matches_regex':
                    case 'not_matches_regex':
                        try {
                            const [, pattern, flags] = value.match(/\/(.*)\/(.*)/);
                            const regex = new RegExp(pattern, flags);
                            baseResult = regex.test(target); // Use original target for case-sensitive regex
                            reason = `Regex /${pattern}/${flags} ${baseResult ? 'matched' : 'did not match'} target: "${target}"`;
                        } catch (e) {
                            baseResult = false;
                            reason = `Invalid regex pattern: "${value}"`;
                        }
                        break;
                    case 'contains':
                        baseResult = lowerCaseTarget.includes(lowerCaseValue);
                        reason = `Target "${target}" ${baseResult ? 'contains' : 'does not contain'} "${value}"`;
                        break;
                    case 'equals':
                        baseResult = lowerCaseTarget === lowerCaseValue;
                        reason = `Target "${target}" ${baseResult ? 'equals' : 'does not equal'} "${value}"`;
                        break;
                    case 'starts_with':
                        baseResult = lowerCaseTarget.startsWith(lowerCaseValue);
                        reason = `Target "${target}" ${baseResult ? 'starts with' : 'does not start with'} "${value}"`;
                        break;
                    case 'ends_with':
                        baseResult = lowerCaseTarget.endsWith(lowerCaseValue);
                        reason = `Target "${target}" ${baseResult ? 'ends with' : 'does not end with'} "${value}"`;
                        break;
                }
                // Handle negation for string types
                if (operator.startsWith('not_')) {
                    match = !baseResult;
                } else {
                    match = baseResult;
                }
            }
            // The logic for array-based types (tag)
            else if (Array.isArray(target)) {
                switch (operator) {
                    case 'equals': // "is"
                        match = target.includes(lowerCaseValue);
                        reason = `Tag list [${target.join(', ')}] ${match ? 'contains' : 'does not contain'} tag "${value}"`;
                        break;
                    case 'not_equals': // "is not"
                        match = !target.includes(lowerCaseValue);
                        reason = `Tag list [${target.join(', ')}] ${match ? 'does not contain' : 'contains'} tag "${value}"`;
                        break;
                    default:
                        reason = `Operator "${operator}" is not valid for type "tag". Use "is" or "is not".`;
                        match = false;
                }
            }
        } catch (e) {
            reason = `Error during evaluation: ${e.message}`;
            match = false;
        }

        if (isDebug) {
            const style = `color: ${match ? 'green' : 'orange'}`;
            console.log(`- Rule (${type} ${operator} "${value}") -> %c${match ? 'PASS' : 'FAIL'}`, style);
            console.log(`  Reason: ${reason}`);
        }

        return match;
    }


    /**
     * Renders a tag-based heatmap widget with inline settings
     */
    async renderTagHeatmapWidget(widgetContainer, widgetKey) {
        const config = this.plugin.settings.tagHeatmapConfig;
        let isShowingSettings = false;

        // Use YOUR existing populateSingleHeatmapWidget but intercept the header to add settings icon
        const renderHeatmap = async () => {
            isShowingSettings = false;

            // Build tag-based data map
            const dataMap = new Map();
            if (config.tags?.length > 0) {
                const files = this.app.vault.getMarkdownFiles();
                for (const file of files) {
                    const cache = this.app.metadataCache.getFileCache(file);
                    if (!cache) continue;

                    // Count tag occurrences in this file
                    let tagCount = 0;

                    // Count inline tags in content
                    if (cache.tags) {
                        cache.tags.forEach(tagObj => {
                            const tag = tagObj.tag.replace(/^#/, '');
                            if (config.tags.includes(tag)) {
                                tagCount++;
                            }
                        });
                    }

                    // Count frontmatter tags
                    if (cache.frontmatter?.tags) {
                        const frontmatterTags = Array.isArray(cache.frontmatter.tags)
                            ? cache.frontmatter.tags
                            : [cache.frontmatter.tags];
                        frontmatterTags.forEach(tag => {
                            const normalizedTag = typeof tag === 'string' ? tag.replace(/^#/, '') : tag;
                            if (config.tags.includes(normalizedTag)) {
                                tagCount++;
                            }
                        });
                    }

                    if (tagCount === 0) continue;

                    // Extract dates
                    const dates = [];
                    if (config.dateSources.fileCreated) {
                        dates.push(moment(file.stat.ctime).format('YYYY-MM-DD'));
                    }
                    if (config.dateSources.frontmatter && cache.frontmatter) {
                        (config.frontmatterFields || ['date']).forEach(field => {
                            const val = cache.frontmatter[field];
                            const m = moment(val);
                            if (m.isValid()) dates.push(m.format('YYYY-MM-DD'));
                        });
                    }
                    if (config.dateSources.noteTitle) {
                        const match = file.basename.match(/\d{4}-\d{2}-\d{2}/);
                        if (match) dates.push(match[0]);
                    }

                    // Add file to map multiple times based on tag count
                    dates.forEach(d => {
                        if (!dataMap.has(d)) dataMap.set(d, []);
                        // Add the file once for each tag occurrence
                        for (let i = 0; i < tagCount; i++) {
                            dataMap.get(d).push(file);
                        }
                    });
                }
            }

            // ============ REPLACE THIS SECTION ============
            // Calculate date range - extend to data boundaries but ensure minimum range
            let startDate, endDate;

            if (dataMap.size > 0) {
                // Get all dates and find min/max
                const allDates = Array.from(dataMap.keys()).map(d => moment(d));
                const minDate = moment.min(allDates);
                const maxDate = moment.max(allDates);

                // Extend range to start of earliest month and end of latest month
                let dataStartDate = minDate.clone().startOf('month');
                let dataEndDate = maxDate.clone().endOf('month');

                // Ensure current month is included
                const today = moment();
                if (today.isAfter(dataEndDate)) {
                    dataEndDate = today.clone().endOf('month');
                }

                // Calculate the span in months
                const monthsSpan = dataEndDate.diff(dataStartDate, 'months') + 1;

                // Ensure MINIMUM 12 months to prevent cell stretching
                if (monthsSpan < 12) {
                    // Extend the range to 12 months, keeping the data centered or aligned
                    const monthsToAdd = 12 - monthsSpan;

                    // If data is recent, extend backwards
                    if (dataEndDate.isSame(today, 'month') || dataEndDate.isAfter(today)) {
                        dataStartDate = dataEndDate.clone().subtract(11, 'months').startOf('month');
                    } else {
                        // Data is old, extend forwards to current month
                        dataEndDate = today.clone().endOf('month');
                        // Recalculate if still less than 12 months
                        if (dataEndDate.diff(dataStartDate, 'months') + 1 < 12) {
                            dataStartDate = dataEndDate.clone().subtract(11, 'months').startOf('month');
                        }
                    }
                }

                startDate = dataStartDate;
                endDate = dataEndDate;
            } else {
                // No data found - use default range
                startDate = moment().subtract(11, 'months').startOf('month');
                endDate = moment().endOf('month');
            }
            // ============ END REPLACE SECTION ============

            // Generate gradient from base color
            const base = config.color || 'rgba(74, 144, 226, 1)';
            const m = base.match(/(\d+),\s*(\d+),\s*(\d+)/);
            const gradient = m ? [
                `rgba(${m[1]}, ${m[2]}, ${m[3]}, 0.4)`,
                `rgba(${m[1]}, ${m[2]}, ${m[3]}, 0.6)`,
                `rgba(${m[1]}, ${m[2]}, ${m[3]}, 0.8)`,
                `rgba(${m[1]}, ${m[2]}, ${m[3]}, 1)`
            ] : base;

            // Call YOUR existing function
            await this.populateSingleHeatmapWidget(
                widgetContainer,
                config.name,
                dataMap,
                gradient,
                {
                    startDate: startDate,
                    endDate: endDate
                },
                widgetKey
            );

            // Add settings icon to the existing header
            const header = widgetContainer.querySelector('.cpwn-pm-widget-header');
            const totalCount = header.querySelector('.cpwn-heatmap-total-count');

            if (header && totalCount) {
                let settingsIcon = header.querySelector('.cpwn-heatmap-settings-icon');
                if (!settingsIcon) {
                    // Only create if it doesn't exist
                    settingsIcon = header.createDiv({ cls: 'cpwn-heatmap-settings-icon' });
                    setIcon(settingsIcon, 'settings');
                    settingsIcon.setAttribute('aria-label', 'Configure widget');
                    header.insertBefore(settingsIcon, totalCount);

                    settingsIcon.addEventListener('click', (e) => {
                        e.stopPropagation();
                        renderSettings();
                    });
                }
            }
        };


        const renderSettings = () => {
            isShowingSettings = true;
            widgetContainer.empty();

            const isCollapsed = this.plugin.settings.collapsedHeatmaps?.[widgetKey] || false;
            if (isCollapsed) widgetContainer.addClass('cpwn-is-collapsed');

            // Check if chevrons should be shown
            let showChevron = true;
            if (typeof this.plugin.settings.overrideShowChevron === 'boolean') {
                showChevron = this.plugin.settings.overrideShowChevron;
            } else if (typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean') {
                showChevron = this.plugin.settings.showTaskWidgetChevrons;
            }

            // Header with action buttons in tabs
            const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });

            let collapseIcon;
            if (showChevron) {
                collapseIcon = header.createDiv({ cls: 'cpwn-heatmap-collapse-icon' });
                setIcon(collapseIcon, 'chevron-down');
            }

            const titleEl = header.createEl('h3', { text: config.name });
            const settingsIcon = header.createDiv({ cls: 'cpwn-heatmap-settings-icon is-active' });
            setIcon(settingsIcon, 'settings');
            const totalCount = header.createDiv({ cls: 'cpwn-heatmap-total-count', text: '0' });

            settingsIcon.addEventListener('click', (e) => {
                e.stopPropagation();
                renderHeatmap();
            });

            if (collapseIcon) {
                collapseIcon.addEventListener('click', async () => {
                    const collapsed = widgetContainer.classList.toggle('cpwn-is-collapsed');
                    if (!this.plugin.settings.collapsedHeatmaps) this.plugin.settings.collapsedHeatmaps = {};
                    this.plugin.settings.collapsedHeatmaps[widgetKey] = collapsed;
                    await this.plugin.saveSettings();
                });
            }

            // Settings content
            const content = widgetContainer.createDiv({ cls: 'cpwn-heatmap-settings-container' });
            let activeTab = 'general';
            const tabNav = content.createDiv({ cls: 'cpwn-settings-tabs' });
            const tabContent = content.createDiv({ cls: 'cpwn-settings-tab-content' });

            // Store original config for cancel
            const originalConfig = JSON.parse(JSON.stringify(config));

            const renderTab = (tabId) => {
                tabNav.querySelectorAll('.cpwn-settings-tab').forEach(btn => {
                    btn.classList.toggle('is-active', btn.dataset.tab === tabId);
                });
                tabContent.empty();

                if (tabId === 'general') {

                    tabContent.createEl('p', {
                        text: 'Set the widget name and choose the heatmap grid color.',
                        cls: 'cpwn-setting-description'
                    });

                    // Widget name + color picker in same row
                    const nameColorRow = tabContent.createDiv({ cls: 'cpwn-setting-row' });

                    const nameSection = nameColorRow.createDiv({ cls: 'cpwn-setting-item cpwn-flex-grow' });
                    nameSection.createDiv({ text: 'Widget name', cls: 'cpwn-setting-label' });
                    const nameInput = nameSection.createEl('input', { type: 'text', value: config.name });
                    nameInput.addEventListener('change', () => {
                        config.name = nameInput.value;
                        titleEl.setText(nameInput.value);
                    });

                    const colorSection = nameColorRow.createDiv({ cls: 'cpwn-setting-item' });
                    colorSection.createDiv({ text: 'Color', cls: 'cpwn-setting-label' });
                    const colorPicker = colorSection.createDiv({ cls: 'cpwn-color-picker-inline' });
                    const colorInput = colorPicker.createEl('input', { type: 'color' });

                    const rgba = config.color.match(/(\d+),\s*(\d+),\s*(\d+)/);
                    if (rgba) {
                        const hex = '#' + [1, 2, 3].map(i => parseInt(rgba[i]).toString(16).padStart(2, '0')).join('');
                        colorInput.value = hex;
                    }
                    colorInput.addEventListener('change', () => {
                        const r = parseInt(colorInput.value.slice(1, 3), 16);
                        const g = parseInt(colorInput.value.slice(3, 5), 16);
                        const b = parseInt(colorInput.value.slice(5, 7), 16);
                        config.color = `rgba(${r}, ${g}, ${b}, 1)`;
                    });

                } else if (tabId === 'tags') {
                    tabContent.createEl('p', {
                        text: 'Add one or more tags to track in this heatmap.',
                        cls: 'cpwn-setting-description'
                    });

                    if (!config.tags) config.tags = [];

                    // Add tag section - horizontal layout
                    const addTagRow = tabContent.createDiv({ cls: 'cpwn-setting-row' });

                    const inputSection = addTagRow.createDiv({ cls: 'cpwn-setting-item cpwn-add-tag-input-section' });
                    inputSection.createDiv({ text: 'Add tag', cls: 'cpwn-setting-label' });
                    const inputWrapper = inputSection.createDiv({ cls: 'cpwn-add-tag-input-wrapper' });
                    const tagInput = inputWrapper.createEl('input', {
                        type: 'text',
                        placeholder: 'tag-name',
                        cls: 'cpwn-tag-input'
                    });
                    new TagSuggest(this.app, tagInput, this);
                    const addBtn = inputWrapper.createEl('button', { text: 'Add', cls: 'mod-cta' });

                    // Tag pills on right
                    const pillSection = addTagRow.createDiv({ cls: 'cpwn-setting-item cpwn-flex-grow' });
                    pillSection.createDiv({ text: 'Tags', cls: 'cpwn-setting-label' });
                    const tagList = pillSection.createDiv({ cls: 'cpwn-tag-pill-list-inline' });

                    const renderTags = () => {
                        tagList.empty();
                        if (config.tags.length === 0) {
                            tagList.createDiv({
                                text: 'No tags added',
                                cls: 'cpwn-tag-empty-state'
                            });
                        } else {
                            config.tags.forEach((tag, i) => {
                                const pill = tagList.createDiv({ cls: 'cpwn-tag-pill' });
                                pill.createSpan({ text: `#${tag}`, cls: 'cpwn-tag-pill-text' });
                                const removeBtn = pill.createDiv({ cls: 'cpwn-tag-pill-remove' });
                                setIcon(removeBtn, 'x');
                                removeBtn.addEventListener('click', () => {
                                    config.tags.splice(i, 1);
                                    renderTags();
                                });
                            });
                        }
                    };
                    renderTags();

                    const addTag = () => {
                        const tag = tagInput.value.trim().replace(/^#/, '');
                        if (tag && !config.tags.includes(tag)) {
                            config.tags.push(tag);
                            tagInput.value = '';
                            renderTags();
                        }
                    };
                    addBtn.addEventListener('click', addTag);
                    tagInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTag(); });

                } else if (tabId === 'dates') {
                    tabContent.createEl('p', {
                        text: 'Choose date sources (can select multiple).',
                        cls: 'cpwn-setting-description'
                    });

                    if (!config.dateSources) config.dateSources = { fileCreated: true, frontmatter: false, noteTitle: false };

                    const createCheckbox = (label, checked, onChange) => {
                        const section = tabContent.createDiv({ cls: 'cpwn-setting-item' });
                        const labelEl = section.createDiv({ cls: 'cpwn-setting-checkbox-label' });
                        const checkbox = labelEl.createEl('input', { type: 'checkbox' });
                        checkbox.checked = checked;
                        labelEl.createSpan({ text: label });
                        checkbox.addEventListener('change', onChange);
                        return { section, checkbox };
                    };

                    createCheckbox('File creation date', config.dateSources.fileCreated, () => {
                        config.dateSources.fileCreated = !config.dateSources.fileCreated;
                    });

                    const { section: fmSection } = createCheckbox('Frontmatter date properties', config.dateSources.frontmatter, () => {
                        config.dateSources.frontmatter = !config.dateSources.frontmatter;
                        fieldsContainer.style.display = config.dateSources.frontmatter ? 'block' : 'none';
                    });

                    if (!config.frontmatterFields) config.frontmatterFields = ['date', 'created'];
                    const fieldsContainer = fmSection.createDiv({ cls: 'cpwn-frontmatter-fields' });
                    fieldsContainer.style.display = config.dateSources.frontmatter ? 'block' : 'none';
                    fieldsContainer.createDiv({ text: 'Properties:', cls: 'cpwn-setting-sublabel' });
                    const fieldsInput = fieldsContainer.createEl('input', {
                        type: 'text',
                        value: config.frontmatterFields.join(', '),
                        cls: 'cpwn-frontmatter-input',
                        placeholder: 'date, created'
                    });
                    fieldsInput.addEventListener('change', () => {
                        config.frontmatterFields = fieldsInput.value.split(',').map(f => f.trim()).filter(f => f);
                    });

                    createCheckbox('Date in note title (YYYY-MM-DD)', config.dateSources.noteTitle, () => {
                        config.dateSources.noteTitle = !config.dateSources.noteTitle;
                    });
                } else if (tabId === 'link') {
    tabContent.createEl('p', { 
        text: 'Click the total count to open a specific note. Paste an Obsidian URL or file path.', 
        cls: 'cpwn-setting-description' 
    });
    
    // Initialize linkPath if not set
    if (!config.linkPath) config.linkPath = '';
    
    const linkSection = tabContent.createDiv({ cls: 'cpwn-setting-item' });
    linkSection.createDiv({ text: 'Note path', cls: 'cpwn-setting-label' });
    
    const linkInputWrapper = linkSection.createDiv({ cls: 'cpwn-setting-row' });
    
    const linkInput = linkInputWrapper.createEl('input', { 
        type: 'text', 
        value: config.linkPath || '', 
        cls: 'cpwn-frontmatter-input', 
        placeholder: 'Paste Obsidian URL or path here'
    });
    
    // Helper function to parse Obsidian URLs
    const parseObsidianUrl = (input) => {
        const trimmed = input.trim();
        
        // Check if it's an obsidian:// URL
        if (trimmed.startsWith('obsidian://open?')) {
            try {
                const url = new URL(trimmed);
                const filePath = url.searchParams.get('file');
                if (filePath) {
                    // Decode URL encoding (%20 -> space, etc.)
                    return decodeURIComponent(filePath);
                }
            } catch (e) {
                // If parsing fails, return original
                return trimmed;
            }
        }
        
        // Otherwise return as-is (assume it's already a path)
        return trimmed;
    };
    
    linkInput.addEventListener('input', () => {
        const parsed = parseObsidianUrl(linkInput.value);
        config.linkPath = parsed;
        
        // Update the input to show the clean path
        if (parsed !== linkInput.value) {
            linkInput.value = parsed;
        }
        
        updateLinkStatus();
    });
    
    linkInput.addEventListener('paste', (e) => {
        // Small delay to let paste complete, then parse
        setTimeout(() => {
            const parsed = parseObsidianUrl(linkInput.value);
            config.linkPath = parsed;
            linkInput.value = parsed;
            updateLinkStatus();
        }, 10);
    });
    
    // Status indicator
    const statusEl = linkSection.createDiv({ 
        cls: 'cpwn-setting-sublabel',
        attr: { style: 'margin-top: 8px;' }
    });
    
    const updateLinkStatus = () => {
        statusEl.empty();
        
        if (!config.linkPath) {
            statusEl.setText('No link set');
            statusEl.style.color = 'var(--text-muted)';
            return;
        }
        
        // Try to find the file (with or without .md extension)
        let file = this.app.vault.getAbstractFileByPath(config.linkPath);
        if (!file && !config.linkPath.endsWith('.md')) {
            file = this.app.vault.getAbstractFileByPath(config.linkPath + '.md');
            if (file) {
                // Auto-add .md extension if found
                config.linkPath = config.linkPath + '.md';
                linkInput.value = config.linkPath;
            }
        }
        
        if (file) {
            statusEl.setText(`✓ Link set to: ${config.linkPath}`);
            statusEl.style.color = 'var(--text-success)';
        } else {
            statusEl.setText(`⚠ Note not found: ${config.linkPath}`);
            statusEl.style.color = 'var(--text-error)';
        }
    };
    
    updateLinkStatus();
    
    // Helper text
    const helperText = linkSection.createDiv({ 
        cls: 'cpwn-setting-description',
        attr: { style: 'margin-top: 12px; font-size: 0.9em; opacity: 0.7;' }
    });
    helperText.setText('Tip: Right-click a note → "Copy Obsidian URL" and paste here. The path will be extracted automatically.');
}


            };

            // Create tab buttons
            [
                { id: 'general', label: 'General' },
                { id: 'tags', label: 'Tags' },
                { id: 'dates', label: 'Date Source' },
                { id: 'link', label: 'Link' }
            ].forEach(tab => {
                const btn = tabNav.createEl('button', { text: tab.label, cls: 'cpwn-settings-tab' });
                btn.dataset.tab = tab.id;
                if (tab.id === activeTab) btn.addClass('is-active');
                btn.addEventListener('click', () => { activeTab = tab.id; renderTab(tab.id); });
            });

            // Action buttons in tab bar
            const actionButtons = tabNav.createDiv({ cls: 'cpwn-settings-action-buttons' });

            const cancelBtn = actionButtons.createDiv({ cls: 'cpwn-settings-action-btn', attr: { 'aria-label': 'Cancel' } });
            setIcon(cancelBtn, 'x');
            cancelBtn.addEventListener('click', () => {
                // Restore original config
                Object.assign(config, originalConfig);
                renderHeatmap();
            });

            const saveBtn = actionButtons.createDiv({ cls: 'cpwn-settings-action-btn cpwn-save-btn', attr: { 'aria-label': 'Save' } });
            setIcon(saveBtn, 'check');
            saveBtn.addEventListener('click', async () => {
                await this.plugin.saveSettings();
                await renderHeatmap();
                new Notice('Settings saved');
            });

            renderTab(activeTab);
        };



        await renderHeatmap();
    }





    // Populates the dashboard in "Creation" mode.
    async populateCreationDashboard(widgetGrid, modifiedFile = null) {
        const searchTerm = this.dashboardSearchTerm.toLowerCase();
        const finalOrder = this._getFinalWidgetOrder('creation');

        // 1. Prepare Data Maps (Same as before)
        const dailyNotesMap = new Map();
        const regularNotesMap = new Map();

        for (const [dateStr, filesOrFile] of this.allCreatedNotesMap.entries()) {
            const files = Array.isArray(filesOrFile) ? filesOrFile : [filesOrFile];
            files.forEach(file => {
                if (!file) return;
                if (this.isDailyNote(file)) {
                    if (!dailyNotesMap.has(dateStr)) dailyNotesMap.set(dateStr, []);
                    dailyNotesMap.get(dateStr).push(file);
                } else {
                    if (!regularNotesMap.has(dateStr)) regularNotesMap.set(dateStr, []);
                    regularNotesMap.get(dateStr).push(file);
                }
            });
        }

        // 2. Iterate through the widget order
        for (const widgetKey of finalOrder) {

            try {

                // --- STABLE ID GENERATION ---
                const widgetContainerId = `cpwn-creation-widget-${widgetKey}`;
                let widgetContainer = widgetGrid.querySelector(`#${widgetContainerId}`);

                // --- A. Custom Heatmaps ---
                if (widgetKey.startsWith('custom-')) {
                    const index = parseInt(widgetKey.split('-')[1], 10);
                    const heatmapConfig = this.plugin.settings.customHeatmaps?.[index];
                    if (heatmapConfig) {
                        if (searchTerm && !heatmapConfig.name.toLowerCase().includes(searchTerm)) {
                            if (widgetContainer) widgetContainer.style.display = 'none';
                            continue;
                        }

                        // CHANGE: Pass 'modifiedFile' as the 4th argument
                        await this.renderSingleHeatmap(widgetGrid, heatmapConfig, index, widgetKey, modifiedFile);
                    }
                    continue;
                }

                // --- B. Goal Widgets ---
                if (widgetKey === 'goals') {
                    const goals = this.plugin.settings.goals || [];

                    // Goal widgets are special because one key ('goals') creates multiple DOM elements.
                    // We can check if they exist, but typically goal widgets are fast to rebuild.
                    // To preserve them, we'd need to wrap them in a container.
                    // For now, simplest path is to check if ANY goal widget exists.
                    // If you want partial updates for goals, you'd wrap them in a main 'goals-container'.

                    // Current implementation creates multiple divs directly in widgetGrid.
                    // We will skip partial optimization for goals to ensure no functionality loss,
                    // or you can implement a "Goals Wrapper" logic here.

                    // Existing Logic (Standard):
                    const goalTracker = new GoalTracker(this.app, this.plugin.settings);

                    // Remove old goal widgets if we are doing a full refresh of them 
                    // (Since they don't have a single parent container in the original code)
                    const existingGoals = widgetGrid.querySelectorAll('.cpwn-goal-widget');
                    existingGoals.forEach(el => el.remove());

                    for (const goal of goals) {
                        if (searchTerm && !goal.name.toLowerCase().includes(searchTerm)) continue;

                        const goalContainer = widgetGrid.createDiv({
                            cls: 'cpwn-pm-widget-container cpwn-pm-widget-small cpwn-goal-widget'
                        });
                        goalContainer.dataset.goalId = goal.id;
                        goalContainer.dataset.goalType = goal.type;

                        const progress = await goalTracker.calculateProgress(goal);
                        const isMet = progress.current >= goal.target;
                        const header = goalContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
                        header.createEl('h3', { text: goal.name });
                        const content = goalContainer.createDiv({ cls: 'cpwn-goal-content' });
                        content.createDiv({ cls: `cpwn-goal-value ${isMet ? 'is-met' : ''}`, text: `${progress.current} / ${goal.target}` });
                        const barContainer = content.createDiv({ cls: 'cpwn-goal-progress-container' });
                        const bar = barContainer.createDiv({ cls: 'cpwn-goal-progress-bar' });
                        bar.style.width = `${Math.min(100, (progress.current / goal.target) * 100)}%`;
                        if (isMet) bar.addClass('is-met');
                        content.createDiv({ cls: 'cpwn-goal-points', text: `${isMet ? goal.points : 0} pts` });
                    }
                    continue;
                }

                // --- C. Core Heatmaps ---
                const widgetName = DASHBOARDWIDGETS.creation[widgetKey]?.name || '';
                if (widgetName && searchTerm && !widgetName.toLowerCase().includes(searchTerm)) {
                    if (widgetContainer) widgetContainer.style.display = 'none';
                    continue;
                }

                if (['allfilesheatmap', 'dailynotesheatmap', 'regularnotesheatmap', 'assetsheatmap'].includes(widgetKey)) {

                    // Create or Reuse Container
                    if (!widgetContainer) {
                        widgetContainer = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium' });
                        widgetContainer.id = widgetContainerId; // Assign Stable ID
                    } else {
                        widgetContainer.style.display = ''; // Ensure visible
                    }

                    switch (widgetKey) {
                        case 'allfilesheatmap': {
                            const allFilesMap = new Map();
                            this.allCreatedNotesMap.forEach((files, date) => {
                                const fileList = Array.isArray(files) ? files : [files];
                                if (!allFilesMap.has(date)) allFilesMap.set(date, []);
                                allFilesMap.get(date).push(...fileList);
                            });
                            this.assetCreationMap.forEach((files, date) => {
                                const fileList = Array.isArray(files) ? files : [files];
                                if (!allFilesMap.has(date)) allFilesMap.set(date, []);
                                allFilesMap.get(date).push(...fileList);
                            });
                            const gradient = this.createColorGradient('rgba(210, 105, 30, 0.8)');
                            await this.populateSingleHeatmapWidget(widgetContainer, 'All files', allFilesMap, gradient, { modifiedFile }, 'allfilesheatmap');
                            break;
                        }
                        case 'dailynotesheatmap': {
                            const gradient = this.createColorGradient(this.plugin.settings.dailyNoteDotColor);
                            const futureEndDate = moment().add(6, 'months').endOf('month');
                            await this.populateSingleHeatmapWidget(widgetContainer, "Daily notes", dailyNotesMap, gradient, { endDate: futureEndDate, modifiedFile }, 'dailynotesheatmap');
                            break;
                        }
                        case 'regularnotesheatmap': {
                            const gradient = this.createColorGradient(this.plugin.settings.noteCreatedColor);
                            await this.populateSingleHeatmapWidget(widgetContainer, 'Regular notes', regularNotesMap, gradient, { modifiedFile }, 'regularnotesheatmap');
                            break;
                        }
                        case 'assetsheatmap': {
                            if (this.assetCreationMap.size > 0) {
                                const gradient = this.createColorGradient(this.plugin.settings.assetDotColor);
                                await this.populateSingleHeatmapWidget(widgetContainer, 'Assets', this.assetCreationMap, gradient, { modifiedFile }, 'assetsheatmap');
                            } else {
                                // For empty states, we might need to clear the container properly if it was previously a heatmap
                                widgetContainer.empty();
                                this.renderEmptyHeatmapWidget(widgetContainer, 'Assets');
                            }
                            break;
                        }
                    }
                }

                // ADD THIS SECTION for tagHeatmap
                if (widgetKey === 'tagHeatmap') {
                    // Use stable ID like other widgets
                    const widgetContainerId = `cpwn-widget-${widgetKey}`;
                    let widgetContainer = widgetGrid.querySelector(`#${widgetContainerId}`);

                    if (!widgetContainer) {
                        // First render - create container
                        widgetContainer = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium is-heatmap-widget' });
                        widgetContainer.id = widgetContainerId;
                    } else {
                        // Subsequent render - container exists, ensure visible
                        widgetContainer.style.display = '';
                    }

                    // Get or create default config
                    if (!this.plugin.settings.tagHeatmapConfig) {
                        this.plugin.settings.tagHeatmapConfig = {
                            name: 'Tagged notes',
                            tags: [],
                            color: 'rgba(74, 144, 226, 1)',
                            dateSources: { fileCreated: true, frontmatter: false, noteTitle: false },
                            frontmatterFields: ['date', 'created']
                        };
                    }

                    await this.renderTagHeatmapWidget(widgetContainer, widgetKey);
                    continue;
                }


            } catch (error) {
                console.error(`Failed to render widget: ${widgetKey}`, error);
                // Create a red error box so you can see it on screen
                widgetGrid.createDiv({
                    text: `Error rendering ${widgetKey}: ${error.message}`,
                    style: 'color: red; padding: 10px; border: 1px solid red;'
                });
            }


        }
    }

    async updateDailySummary() {
        // 1. Recalculate stats for today
        const goals = await GoalDataAggregator.getTodaysGoals(this.app, this.plugin.settings, this.allTasks);
        const totalGoals = goals.length;
        const offGoalsCount = goals.filter(g => !g.isActiveToday).length;
        const metCount = goals.filter(g => g.isActiveToday && g.isMet).length;

        // 2. Recalculate Level (Points) & History
        const historySettings = { ...this.plugin.settings };
        const rawHistory = await GoalDataAggregator.getPointsHistory(this.app, historySettings, this.allTasks);

        let totalPoints = 0;
        if (Array.isArray(rawHistory)) {
            totalPoints = rawHistory.reduce((acc, day) => acc + (day.totalPoints || 0), 0);
        } else if (rawHistory && rawHistory.datasets) {
            totalPoints = rawHistory.datasets[0].data.reduce((acc, val) => acc + (Number(val) || 0), 0);
        }

        const tracker = new GoalTracker(this.app, historySettings);
        const currentLevel = tracker.getAchievementLevel(totalPoints);

        // Calculate Fresh Score Breakdown (Required for tooltip)
        const todayScore = await tracker.calculateDailyScore(moment(), this.allTasks);

        // 3. Update DOM Elements (Normal Layout)
        const summaryLarge = this.dashboardContentEl.querySelector('#cpwn-daily-summary-large');
        if (summaryLarge) summaryLarge.innerText = `${metCount}/${totalGoals}`;

        const levelTitle = this.dashboardContentEl.querySelector('#cpwn-daily-level-title');
        if (levelTitle) levelTitle.innerText = currentLevel.title;

        const levelIcon = this.dashboardContentEl.querySelector('#cpwn-daily-level-icon');
        if (levelIcon) {
            levelIcon.empty();
            setIcon(levelIcon, currentLevel.icon || 'sprout');
        }

        // 4. Update DOM Elements (Condensed Layout)
        const summaryLargeCond = this.dashboardContentEl.querySelector('#cpwn-daily-summary-large-condensed');
        if (summaryLargeCond) summaryLargeCond.innerText = `${metCount}/${totalGoals}`;

        const levelTitleCond = this.dashboardContentEl.querySelector('#cpwn-daily-level-title-condensed');
        if (levelTitleCond) levelTitleCond.innerText = currentLevel.title;

        const levelIconCond = this.dashboardContentEl.querySelector('#cpwn-daily-level-icon-condensed');
        if (levelIconCond) {
            levelIconCond.empty();
            setIcon(levelIconCond, currentLevel.icon || 'sprout');
        }

        // 5. ATTACH FRESH DATA TO RING WRAPPERS (For Tooltips)
        // This allows the existing 'mouseenter' listener to grab the new data next time you hover.
        const dataPayload = {
            todayScore,
            currentLevel,
            totalPoints,
            rawHistory // Needed for projection calculation
        };

        // Update Normal Ring
        const ringNormal = this.dashboardContentEl.querySelector('#cpwn-daily-level-ring');
        if (ringNormal) ringNormal._freshData = dataPayload;

        // Update Condensed Ring
        const ringCond = this.dashboardContentEl.querySelector('#cpwn-daily-level-ring-condensed');
        if (ringCond) ringCond._freshData = dataPayload;
    }


    async updateMomentumWidget() {
        // 1. Find ALL potential momentum widgets
        const targets = [];
        const normal = this.dashboardContentEl.querySelector('#cpwn-weekly-momentum-widget');
        if (normal) targets.push(normal);

        const condensed = this.dashboardContentEl.querySelector('#cpwn-weekly-momentum-widget-condensed');
        if (condensed) targets.push(condensed);

        if (targets.length === 0) return; // No widgets found to update

        // 2. RE-CALCULATE DATA (Done once for efficiency)
        const historySettings = { ...this.plugin.settings };
        const fullHistory = await GoalDataAggregator.getPointsHistory(this.app, historySettings, this.allTasks);

        let lifetimeTotal = 0;
        if (Array.isArray(fullHistory)) {
            lifetimeTotal = fullHistory.reduce((acc, day) => acc + (day.totalPoints || 0), 0);
        } else if (fullHistory && fullHistory.datasets && fullHistory.datasets[0]) {
            lifetimeTotal = fullHistory.datasets[0].data.reduce((acc, val) => acc + (Number(val) || 0), 0);
        }

        const labels = [];
        const dataPoints = [];
        const breakdowns = [];
        const tracker = new GoalTracker(this.app, historySettings);

        let currentRunningTotal = lifetimeTotal;
        const today = moment();

        for (let i = 0; i < 7; i++) {
            const date = today.clone().subtract(i, 'days');
            labels.unshift(date.format('ddd')); // Or 'dd' for condensed? Chart renderer handles it usually.
            dataPoints.unshift(currentRunningTotal);

            const dailyRes = await tracker.calculateDailyScore(date, this.allTasks);
            breakdowns.unshift(dailyRes.breakdown || { goals: 0, allMet: 0, streak: 0, multiplier: 0 });

            currentRunningTotal -= dailyRes.totalPoints;
        }

        const chartDataObj = {
            labels: labels,
            breakdowns: breakdowns,
            datasets: [{
                label: 'Week goal momentum',
                data: dataPoints,
                borderColor: 'var(--text-accent)',
                backgroundColor: 'rgba(var(--text-accent-rgb), 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.4,
                pointRadius: 3
            }]
        };

        // 3. Render Chart to ALL targets
        for (const container of targets) {
            const contentWrapper = container.querySelector('.cpwn-widget-content');
            if (!contentWrapper) continue;

            const isMinimized = container.classList.contains('cpwn-is-mini') ||
                container.classList.contains('cpwn-is-collapsed') ||
                container.classList.contains('collapsed');

            if (isMinimized) {

                continue;
            } else {
                // Restore interactions when expanded
                contentWrapper.style.pointerEvents = '';
                contentWrapper.style.visibility = '';
            }

            contentWrapper.empty(); // Clear old chart

            const renderer = new CssChartRenderer(contentWrapper);

            // Optional: Check if this specific container is condensed to pass specific options
            const isCondensed = container.id === 'cpwn-weekly-momentum-widget-condensed';
            const options = isCondensed ? { labelClass: 'cpwn-axis-label-large' } : {};

            renderer.renderWeeklyGoalMomentum(chartDataObj, options);
        }
    }


    // Add to PeriodMonthView class
    async updateGoalWidget(goalId) {

        // 1. Find widget
        const widgetEl = this.dashboardContentEl.querySelector(`.cpwn-goal-widget[data-goal-id="${goalId}"]`);

        if (!widgetEl) return;

        // 2. Calculate fresh progress
        // Use GoalDataAggregator because GoalTracker.calculateProgress does not exist.
        const allGoals = await GoalDataAggregator.getTodaysGoals(this.app, this.plugin.settings, this.allTasks);
        const goalResult = allGoals.find(g => g.id === goalId);

        if (!goalResult) return;

        const current = goalResult.current || 0;
        const target = goalResult.target || 0;
        const isMet = goalResult.isMet;
        const pts = goalResult.points;


        // 3. Update UI
        // A. Update Text
        const countEl = widgetEl.querySelector('.cpwn-goal-count-inline');
        if (countEl) {
            countEl.innerText = ` (${current}/${target})`;
        } else {
            const valueEl = widgetEl.querySelector('.cpwn-goal-value');
            if (valueEl) valueEl.innerText = `${current} / ${target}`;
        }

        // B. Update Icon
        const iconSpan = widgetEl.querySelector('.cpwn-goal-icon');
        if (iconSpan) {
            iconSpan.empty();
            setIcon(iconSpan, isMet ? 'square-check' : 'square');

            if (isMet) {
                iconSpan.addClass('is-completed');
                iconSpan.removeClass('is-incomplete');
            } else {
                iconSpan.addClass('is-incomplete');
                iconSpan.removeClass('is-completed');
            }
        }
        // C. Update Points (e.g. "+30" or "-10")
        const pointsSpan = widgetEl.querySelector('.cpwn-goal-points');
        let pointsChanged = false;

        if (pointsSpan) {
            const oldText = pointsSpan.innerText; // e.g. "+30" or "-10"
            const newText = pts > 0 ? `+${pts}` : `${pts}`;

            // Check if the value is actually different
            if (oldText !== newText) {
                pointsChanged = true;

                // Update the text and classes
                pointsSpan.innerText = newText;
                pointsSpan.classList.remove('cpwn-points-neg', 'cpwn-points-pos');
                if (pts < 0) pointsSpan.classList.add('cpwn-points-neg');
                else pointsSpan.classList.add('cpwn-points-pos');
            }
        }

        // D. Trigger Chart Refresh ONLY if points changed
        if (pointsChanged) {
            if (this.debouncedMomentumUpdate) this.debouncedMomentumUpdate();
            this.updateDailySummary();
        }
    }

    async getTaskMetrics() {
        const allTasks = this.allTasks;
        if (!allTasks || allTasks.length === 0) {
            return { completed: 0, open: 0, inProgress: 0, overdue: 0, cancelled: 0, total: 0, someday: 0 };
        }

        const now = moment();

        // Arrays for popups
        const completedTasks = allTasks.filter(t => t.status.type === 'DONE');
        const cancelledTasks = allTasks.filter(t => t.status.type === 'CANCELLED');
        const inProgressTasks = allTasks.filter(t => t.status.type === 'IN_PROGRESS');

        const openTasks = allTasks.filter(t =>
            t.status.type === 'TODO' || t.status.type === 'IN_PROGRESS'
        );

        const overdueTasks = allTasks.filter(t =>
            (t.status.type === 'TODO' || t.status.type === 'IN_PROGRESS') &&
            t.due?.moment?.isBefore(now, 'day')
        );

        const dueTasks = allTasks.filter(t =>
            t.due?.moment && !t.due.moment.isBefore(now, 'day') &&
            t.status.type === 'TODO'
        );

        const somedayTasks = allTasks.filter(t => {
            const hasDueDate = t.due && t.due.moment;
            const isCompleted = t.status?.type === 'DONE' || t.status?.symbol === 'x';
            const isCancelled = t.status?.type === 'CANCELLED';
            return !hasDueDate && !isCompleted && !isCancelled;
        });

        const completedWithCreatedDateTasks = allTasks.filter(t =>
            t.status.type === 'DONE' && t.createdDate
        );

        // Return object containing both the arrays (for Scorecard popups) and counts (for Overview)
        return {
            // Counts (legacy support)
            completed: completedTasks.length,
            open: openTasks.length,
            inProgress: inProgressTasks.length,
            overdue: overdueTasks.length,
            cancelled: cancelledTasks.length,
            total: allTasks.length,
            due: dueTasks.length,
            someday: somedayTasks.length,
            completedWithCreatedDate: completedWithCreatedDateTasks.length,

            // Task Arrays (for scorecard popup support)
            allCompletedTasks: completedTasks,
            cancelledTasks,
            overdueTasks,
            inProgressTasks,
            dueTasks,
            somedayTasks,
            openTasks,
            completedWithCreatedDateTasks
        };
    }


    async getTaskSummaryMetrics() {
        const allTasks = this.allTasks || [];
        const now = moment();

        // --- Define Date Ranges ---
        const todayStart = now.clone().startOf('day');
        const todayEnd = now.clone().endOf('day');
        const tomorrowStart = now.clone().add(1, 'day').startOf('day');
        const tomorrowEnd = now.clone().add(1, 'day').endOf('day');
        const next7DaysStart = now.clone().add(2, 'days').startOf('day');
        const next7DaysEnd = now.clone().add(8, 'days').endOf('day'); // Today + 1 + 7 = 8 days from now

        // --- Initialize Metrics Buckets ---
        const metrics = {
            today: { incomplete: [], completed: [], overdue: [], inProgress: [] },
            tomorrow: { incomplete: [], completed: [], inProgress: [] },
            next7days: { incomplete: [], completed: [], inProgress: [] },
            future: { incomplete: [], inProgress: [] },
            noDue: { incomplete: [], inProgress: [] },
        };

        for (const task of allTasks) {
            // Use the official 'Task' object properties
            const isCompleted = task.status.type === 'DONE';
            const isInProgress = task.status.type === 'IN_PROGRESS';
            const dueDate = task.due?.moment;
            const completionDate = task.done?.moment;

            if (isCompleted && completionDate) {
                // Logic for completed tasks
                if (completionDate.isBetween(todayStart, todayEnd, null, '[]')) {
                    metrics.today.completed.push(task);
                } else if (completionDate.isBetween(tomorrowStart, tomorrowEnd, null, '[]')) {
                    metrics.tomorrow.completed.push(task);
                } else if (completionDate.isBetween(next7DaysStart, next7DaysEnd, null, '[]')) {
                    metrics.next7days.completed.push(task);
                }
            } else if (!isCompleted) {

                if (!dueDate) {
                    if (isInProgress) {
                        metrics.noDue.inProgress.push(task)
                    } else {
                        metrics.noDue.incomplete.push(task);
                    }
                } else if (dueDate.isBefore(todayStart, 'day')) {
                    metrics.today.overdue.push(task);
                } else if (dueDate.isBetween(todayStart, todayEnd, null, '[]')) {
                    if (isInProgress) metrics.today.inProgress.push(task);
                    else metrics.today.incomplete.push(task);
                } else if (dueDate.isBetween(tomorrowStart, tomorrowEnd, null, '[]')) {
                    if (isInProgress) metrics.tomorrow.inProgress.push(task);
                    else metrics.tomorrow.incomplete.push(task);
                } else if (dueDate.isBetween(next7DaysStart, next7DaysEnd, null, '[]')) {
                    if (isInProgress) metrics.next7days.inProgress.push(task);
                    else metrics.next7days.incomplete.push(task);
                } else if (dueDate.isAfter(next7DaysEnd, 'day')) {
                    if (isInProgress) metrics.future.inProgress.push(task);
                    else metrics.future.incomplete.push(task);
                }
            }
        }
        return metrics;
    }

    // Returns weekly task metrics including incomplete, completed, and overdue counts.
    async getWeeklyTaskMetrics() {
        const allTasks = this.allTasks || [];
        const now = moment();
        const startOfToday = now.clone().startOf('day');

        const weekStartsOnMonday = this.plugin.settings.weekStartDay === 'monday';
        const weekStartString = weekStartsOnMonday ? 'isoWeek' : 'week';

        const dateRanges = {
            today: {
                start: startOfToday,
                end: now.clone().endOf('day')
            },
            thisWeek: {
                start: now.clone().startOf(weekStartString),
                end: now.clone().endOf(weekStartString)
            },
            nextWeek: {
                start: now.clone().add(1, 'week').startOf(weekStartString),
                end: now.clone().add(1, 'week').endOf(weekStartString)
            },
            next4Weeks: {
                start: startOfToday,
                end: now.clone().add(4, 'weeks').endOf('day')
            }
        };

        const metrics = {
            today: { incomplete: 0, completed: 0, overdue: 0 },
            thisWeek: { incomplete: 0, completed: 0, overdue: 0 },
            nextWeek: { incomplete: 0, completed: 0, overdue: 0 },
            next4Weeks: { incomplete: 0, completed: 0, overdue: 0 }
        };

        for (const task of allTasks) {
            const isCompleted = task.status === 'x';
            const dueDate = task.dueDate ? moment(task.dueDate) : null;
            const completionDate = task.completionDate ? moment(task.completionDate) : null;

            if (isCompleted && completionDate) {
                for (const key in dateRanges) {
                    if (completionDate.isBetween(dateRanges[key].start, dateRanges[key].end, 'day', '[]')) {
                        metrics[key].completed++;
                    }
                }
            } else if (!isCompleted && dueDate) {
                if (dueDate.isBefore(startOfToday, 'day')) {
                    // Overdue tasks are counted in all relevant future periods
                    for (const key in dateRanges) {
                        metrics[key].overdue++;
                    }
                } else {
                    for (const key in dateRanges) {
                        if (dueDate.isBetween(dateRanges[key].start, dateRanges[key].end, 'day', '[]')) {
                            metrics[key].incomplete++;
                        }
                    }
                }
            }
        }
        return metrics;
    }

    // Determines the final order and visibility of widgets for a given dashboard type.
    _getFinalWidgetOrder(dashboardType) {
        const visibilityKey = `${dashboardType}DashboardWidgets`;
        const orderKey = `${dashboardType}DashboardOrder`;
        const defaultWidgets = DASHBOARDWIDGETS[dashboardType];

        const savedVisibility = this.plugin.settings[visibilityKey] || {};
        const savedOrder = this.plugin.settings[orderKey] || [];

        let allWidgetKeys = Object.keys(defaultWidgets);

        if (dashboardType === 'tasks') {
            (this.plugin.settings.tasksStatsWidgets || []).forEach(widget => {
                allWidgetKeys.push(widget.widgetKey);
            });
        }

        if (dashboardType === 'creation') {
            this.plugin.settings.customHeatmaps?.forEach((_, index) => {
                allWidgetKeys.push(`custom-${index}`);
            });
        }

        const finalOrder = [...new Set([...savedOrder, ...allWidgetKeys])];

        // This ensures new widgets are visible by default and deleted ones are removed.
        return finalOrder.filter(key => {
            const existsInMasterList = allWidgetKeys.includes(key);
            const isVisible = savedVisibility[key] !== false;
            return existsInMasterList && isVisible;
        });
    }

    // Returns weekly task metrics including incomplete, completed, and overdue counts.
    async getWeeklyTaskMetrics() {
        const allTasks = this.allTasks || [];
        const now = moment();
        const startOfToday = now.clone().startOf('day');

        const weekStartsOnMonday = this.plugin.settings.weekStartDay === 'monday';
        const weekStartString = weekStartsOnMonday ? 'isoWeek' : 'week';

        const dateRanges = {
            today: {
                start: startOfToday,
                end: now.clone().endOf('day')
            },
            thisWeek: {
                start: now.clone().startOf(weekStartString),
                end: now.clone().endOf(weekStartString)
            },
            nextWeek: {
                start: now.clone().add(1, 'week').startOf(weekStartString),
                end: now.clone().add(1, 'week').endOf(weekStartString)
            },
            next4Weeks: {
                start: startOfToday,
                end: now.clone().add(4, 'weeks').endOf('day')
            }
        };

        const metrics = {
            today: { incomplete: 0, completed: 0, overdue: 0 },
            thisWeek: { incomplete: 0, completed: 0, overdue: 0 },
            nextWeek: { incomplete: 0, completed: 0, overdue: 0 },
            next4Weeks: { incomplete: 0, completed: 0, overdue: 0 }
        };

        for (const task of allTasks) {
            const isCompleted = task.status === 'x';
            const dueDate = task.dueDate ? moment(task.dueDate) : null;
            const completionDate = task.completionDate ? moment(task.completionDate) : null;

            if (isCompleted && completionDate) {
                for (const key in dateRanges) {
                    if (completionDate.isBetween(dateRanges[key].start, dateRanges[key].end, 'day', '[]')) {
                        metrics[key].completed++;
                    }
                }
            } else if (!isCompleted && dueDate) {
                if (dueDate.isBefore(startOfToday, 'day')) {
                    for (const key in dateRanges) {
                        metrics[key].overdue++;
                    }
                } else {
                    for (const key in dateRanges) {
                        if (dueDate.isBetween(dateRanges[key].start, dateRanges[key].end, 'day', '[]')) {
                            metrics[key].incomplete++;
                        }
                    }
                }
            }
        }
        return metrics;
    }

    // Builds maps of upcoming and overdue tasks grouped by their due dates.
    async getTaskMaps() {
        const upcomingMap = new Map();
        const overdueMap = new Map();
        const allTasks = this.allTasks;
        const now = moment();

        for (const task of allTasks) {
            // We only care about incomplete tasks with a due date
            if (task.status !== 'x' && task.status !== '-' && task.dueDate) {
                const dueDate = moment(task.dueDate);
                const isOverdue = dueDate.isBefore(now, 'day');
                const dateKey = dueDate.format('YYYY-MM-DD');

                // Add to the appropriate map
                if (isOverdue) {
                    if (!overdueMap.has(dateKey)) {
                        overdueMap.set(dateKey, []);
                    }
                    overdueMap.get(dateKey).push(task);
                } else if (dueDate.isSameOrAfter(now, 'day')) {
                    // Only include future tasks in the upcoming map
                    if (!upcomingMap.has(dateKey)) {
                        upcomingMap.set(dateKey, []);
                    }
                    upcomingMap.get(dateKey).push(task);
                }
            }
        }
        return { upcomingMap, overdueMap };
    }

    // Renders an empty heatmap widget with a message.
    renderEmptyHeatmapWidget(parent, title, message = 'No files found matching the filter criteria.') {
        const widgetContainer = parent.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-empty-widget' });

        const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
        header.createEl('h3', { text: title });

        widgetContainer.createDiv({
            text: message,
            cls: 'cpwn-pm-empty-widget-message'
        });
    }

    // Helper to check if a widget is in a collapsed section
    isWidgetInCollapsedSection(widgetKey, order, settings) {
        const widgetIndex = order.indexOf(widgetKey);

        // Look backwards to find the parent section
        for (let i = widgetIndex - 1; i >= 0; i--) {
            const prevConfig = settings.tasksStatsWidgets.find(w => w.widgetKey === order[i]);
            if (prevConfig && prevConfig.type === 'section-header') {
                return prevConfig.isCollapsed === true;
            }
        }
        return false;
    }

    renderSectionHeader(container, config) {
        if (config.isVisible === false) {
            const placeholder = container.createDiv({ cls: 'cpwn-section-header cpwn-section-placeholder' });
            placeholder.style.display = 'none';
            return;
        }

        const sectionHeader = container.createDiv({ cls: 'cpwn-pm-section-header' });
        const textAlign = config.textAlign || 'left';
        sectionHeader.classList.add('cpwn-section-header');

        if (textAlign === 'center') sectionHeader.classList.add('cpwn-section-header-center');
        if (textAlign === 'right') {
            sectionHeader.classList.add('cpwn-section-header-right');
            sectionHeader.classList.add('cpwn-section-icon-left');
        }

        const shouldShowChevron = config.showChevron === 'show' ||
            (config.showChevron === 'global' && this.plugin.settings.showSectionHeaderChevrons);

        // Store reference to icon container so we can update it on click
        let collapseIcon = null;
        if (shouldShowChevron) {
            collapseIcon = sectionHeader.createDiv({ cls: 'cpwn-pm-section-collapse-icon' });
            setIcon(collapseIcon, config.isCollapsed ? (textAlign === 'right' ? 'chevron-left' : 'chevron-right') : 'chevron-down');
        }

        if (config.icon) {
            const iconEl = sectionHeader.createDiv({ cls: 'cpwn-pm-section-icon' });
            setIcon(iconEl, config.icon);
            if (config.iconColor) {
                const svgEl = iconEl.querySelector('svg');
                if (svgEl) svgEl.style.setProperty('color', config.iconColor, 'important');
            }
        }

        const nameEl = sectionHeader.createSpan({ text: config.name, cls: 'cpwn-pm-section-name' });
        nameEl.style.flexGrow = '1';
        nameEl.style.textAlign = textAlign;
        if (config.textColor) nameEl.style.setProperty('color', config.textColor, 'important');
        if (config.fontWeight) {
            const weight = config.fontWeight === 'bold' ? 'bold' : config.fontWeight === 'italic' ? 'normal' : 'normal';
            nameEl.style.setProperty('font-weight', weight, 'important');

            // Handle italic separately
            const style = config.fontWeight === 'italic' ? 'italic' : 'normal';
            nameEl.style.setProperty('font-style', style, 'important');
        }
        if (config.fontSize) nameEl.style.setProperty('font-size', `${config.fontSize}px`, 'important');

        sectionHeader.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();

            // 1. Toggle State
            config.isCollapsed = !config.isCollapsed;

            // 2. Update Icon Immediately
            if (collapseIcon) {
                const iconName = config.isCollapsed
                    ? (textAlign === 'right' ? 'chevron-left' : 'chevron-right')
                    : 'chevron-down';
                setIcon(collapseIcon, iconName);
            }

            // 3. Save Settings Silently (Do not await if you want instant UI)
            this.plugin.saveData(this.plugin.settings);

            // 4. Toggle Visibility of Siblings (The "No-Flash" Fix)
            // This loop grabs every element after the header until it hits the next header
            let sibling = sectionHeader.nextElementSibling;
            let foundWidgets = false;

            while (sibling) {
                // Stop if we reach the next section header
                if (sibling.classList.contains('cpwn-section-header')) {
                    break;
                }

                // Toggle display based on new collapsed state
                if (config.isCollapsed) {
                    sibling.style.display = 'none';
                } else {
                    sibling.style.display = ''; // Revert to CSS default (usually block/flex)
                }

                sibling = sibling.nextElementSibling;
                foundWidgets = true;
            }

            // 5. Fallback for "Expand" (Optimization Safety)
            // If we tried to expand, but found no widgets (likely because populateDashboard skipped 
            // rendering them when collapsed), we MUST trigger a full refresh to create them.
            if (!config.isCollapsed && !foundWidgets) {
                this.lastTasksState = '';
                await this.populateDashboard(true);
            }
        });
    }

    // Populates the dashboard in "Tasks" mode.
    async populateTasksDashboard(widgetGrid) {

        const searchTerm = this.dashboardSearchTerm.toLowerCase();
        const finalOrder = this._getFinalWidgetOrder('tasks');

        const now = moment();
        const startOfToday = now.clone().startOf('day');
        const endOfToday = now.clone().endOf('day');
        const startOfTomorrow = now.clone().add(1, 'day').startOf('day');
        const endOfTomorrow = now.clone().add(1, 'day').endOf('day');
        const startOfNext7Days = now.clone().add(2, 'day').startOf('day');
        const endOfNext7Days = now.clone().add(8, 'day').endOf('day');

        const metrics = {
            today: { incomplete: [], completed: [], overdue: [], inProgress: [] },
            tomorrow: { incomplete: [], inProgress: [] },
            next7days: { incomplete: [], inProgress: [] },
            future: { incomplete: [], inProgress: [] },
            noDue: { incomplete: [], inProgress: [] }
        };

        // 1. Correctly process the official Task objects into metric buckets
        for (const task of this.allTasks) {
            const statusType = task.status?.type || '';
            const isCompleted = statusType === 'DONE';
            const isInProgress = statusType === 'IN_PROGRESS';
            const dueDate = task.due?.moment;
            const completionDate = task.done?.moment;

            if (isCompleted) {
                if (this.plugin.settings.showCompletedTasksToday && completionDate && completionDate.isBetween(startOfToday, endOfToday, null, '[]')) {
                    metrics.today.completed.push(task);
                }
            } else if (dueDate) {
                if (dueDate.isBefore(startOfToday, 'day')) {
                    metrics.today.overdue.push(task);
                } else if (dueDate.isBetween(startOfToday, endOfToday, null, '[]')) {
                    (isInProgress ? metrics.today.inProgress : metrics.today.incomplete).push(task);
                } else if (dueDate.isBetween(startOfTomorrow, endOfTomorrow, null, '[]')) {
                    (isInProgress ? metrics.tomorrow.inProgress : metrics.tomorrow.incomplete).push(task);
                } else if (dueDate.isBetween(startOfNext7Days, endOfNext7Days, null, '[]')) {
                    (isInProgress ? metrics.next7days.inProgress : metrics.next7days.incomplete).push(task);
                } else if (dueDate.isAfter(endOfNext7Days, 'day')) {
                    (isInProgress ? metrics.future.inProgress : metrics.future.incomplete).push(task);
                }
            } else {
                (isInProgress ? metrics.noDue.inProgress : metrics.noDue.incomplete).push(task);
            }
        }


        // 2. Render all widgets using the correct, existing function calls
        for (const widgetKey of finalOrder) {

            try {

                if (!this.plugin.settings.tasksDashboardWidgets[widgetKey]) continue;

                let widgetName = DASHBOARDWIDGETS.tasks[widgetKey]?.name || '';


                const customWidgetConfig = (this.plugin.settings.tasksStatsWidgets || []).find(w => w.widgetKey === widgetKey);

                if (customWidgetConfig) widgetName = customWidgetConfig.widgetName;
                if (widgetName && searchTerm && !widgetName.toLowerCase().includes(searchTerm)) continue;

                if (customWidgetConfig && customWidgetConfig.type === 'section-header') {
                    this.renderSectionHeader(widgetGrid, customWidgetConfig);
                    continue; // Skip normal widget rendering
                }

                // Check if this widget should be hidden (in a collapsed section)
                const isInCollapsedSection = this.isWidgetInCollapsedSection(widgetKey, finalOrder, this.plugin.settings);

                switch (widgetKey) {
                    case 'today':
                        this.renderTaskSummaryWidget(widgetGrid, 'Today', metrics.today.incomplete, metrics.today.completed, metrics.today.overdue, metrics.today.inProgress, [], 'today');
                        break;
                    case 'tomorrow':
                        this.renderTaskSummaryWidget(widgetGrid, 'Tomorrow', metrics.tomorrow.incomplete, [], [], metrics.tomorrow.inProgress, [], 'tomorrow');
                        break;
                    case 'next7days':
                        this.renderTaskSummaryWidget(widgetGrid, 'Next 7 days', metrics.next7days.incomplete, [], [], metrics.next7days.inProgress, [], 'next7days');
                        break;
                    case 'futureNoDue': {
                        const combinedIncomplete = metrics.future.incomplete || [];
                        const combinedInProgress = [...(metrics.future.inProgress || []), ...(metrics.noDue.inProgress || [])];
                        this.renderTaskSummaryWidget(widgetGrid, 'Future / No due', combinedIncomplete, [], [], combinedInProgress, metrics.noDue.incomplete, 'futureNoDue');
                        break;
                    }
                    case 'upcomingoverdue': {
                        const upcomingMap = new Map();
                        const overdueMap = new Map();

                        for (const task of this.allTasks) {
                            const statusType = task.status?.type || '';
                            if (statusType === 'DONE' || statusType === 'CANCELLED' || !task.due?.moment) continue;

                            const dateKey = task.due.moment.format('YYYY-MM-DD');

                            if (task.due.moment.isBefore(now, 'day')) {
                                if (!overdueMap.has(dateKey)) overdueMap.set(dateKey, []);
                                overdueMap.get(dateKey).push(task);
                            } else {
                                if (!upcomingMap.has(dateKey)) upcomingMap.set(dateKey, []);
                                upcomingMap.get(dateKey).push(task);
                            }
                        }

                        const totalDataMap = new Map(upcomingMap);
                        for (const [key, tasks] of overdueMap.entries()) {
                            totalDataMap.set(key, [...(totalDataMap.get(key) || []), ...tasks]);
                        }

                        const upcomingGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOpen);
                        const overdueGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOverdue);
                        const futureEndDate = moment().add(12, 'months').endOf('month');

                        const widgetContainer = widgetGrid.createDiv({
                            cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium'
                        });

                        // 2. Assign ID (Use the widgetKey, e.g., 'upcomingoverdue')
                        widgetContainer.id = 'cpwn-widget-upcomingoverdue';

                        // 3. Pass it to the function
                        await this.populateSingleHeatmapWidget(
                            widgetContainer,
                            "Upcoming & overdue tasks",
                            totalDataMap,
                            upcomingGradient,
                            {
                                endDate: futureEndDate,
                                upcomingMap: upcomingMap,
                                overdueMap: overdueMap,
                                overdueGradient: overdueGradient
                            },
                            'upcomingoverdue'
                        );
                        break;
                    }


                    case 'taskcompletionheatmap': {
                        const widgetContainer = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium' });
                        widgetContainer.id = 'cpwn-widget-taskcompletionheatmap';

                        const completionMap = new Map();
                        this.allTasks.forEach(task => {
                            if (task.status.type === 'DONE' && task.done?.moment) { // Corrected check
                                const dateKey = task.done.moment.format('YYYY-MM-DD');
                                if (!completionMap.has(dateKey)) completionMap.set(dateKey, []);
                                completionMap.get(dateKey).push(task);
                            }
                        });
                        const gradient = this.createColorGradient(this.plugin.settings.taskStatusColorCompleted);
                        await this.populateSingleHeatmapWidget(
                            widgetContainer,
                            "Task completion activity",
                            completionMap,
                            gradient,
                            { completionMap },
                            'taskcompletionheatmap');
                        break;
                    }

                    case 'combinedTaskHeatmap': {
                        const widgetContainer = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium' });
                        widgetContainer.id = 'cpwn-widget-combinedTaskHeatmap';

                        // 1. Initialize Maps
                        const completionMap = new Map();
                        const upcomingMap = new Map();
                        const overdueMap = new Map();
                        const totalDataMap = new Map(); // Acts as the master map for rendering cells

                        const today = moment().startOf('day');

                        // 2. Sort Tasks into Buckets
                        this.allTasks.forEach(task => {
                            // --- A. Completed Tasks (Past) ---
                            // Check strict completion status
                            if (task.status.type === 'DONE' && task.done?.moment) {
                                const dateKey = task.done.moment.format('YYYY-MM-DD');

                                if (!completionMap.has(dateKey)) completionMap.set(dateKey, []);
                                completionMap.get(dateKey).push(task);

                                // Add to master map so the cell is created
                                if (!totalDataMap.has(dateKey)) totalDataMap.set(dateKey, []);
                                totalDataMap.get(dateKey).push(task);
                            }
                            // --- B. Incomplete Tasks (Future & Overdue) ---
                            // Check if task is NOT done and has a valid due date
                            else if (task.status.type !== 'DONE' && task.due?.moment) {
                                const dateKey = task.due.moment.format('YYYY-MM-DD');
                                const isOverdue = task.due.moment.isBefore(today, 'day');

                                if (isOverdue) {
                                    if (!overdueMap.has(dateKey)) overdueMap.set(dateKey, []);
                                    overdueMap.get(dateKey).push(task);
                                } else {
                                    if (!upcomingMap.has(dateKey)) upcomingMap.set(dateKey, []);
                                    upcomingMap.get(dateKey).push(task);
                                }

                                // Add to master map so the cell is created
                                if (!totalDataMap.has(dateKey)) totalDataMap.set(dateKey, []);
                                totalDataMap.get(dateKey).push(task);
                            }
                        });

                        // 3. Define Gradients
                        const completionGradient = this.createColorGradient(this.plugin.settings.taskStatusColorCompleted);
                        const overdueGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOverdue);
                        const upcomingGradient = this.createColorGradient(this.plugin.settings.taskStatusColorOpen);

                        // 4. Define Date Range (Critical for showing future empty cells if needed, or just limiting range)
                        // This ensures the grid spans from 11 months ago to 12 months in the future.
                        const startDate = moment().subtract(11, 'months').startOf('month');
                        const endDate = moment().add(12, 'months').endOf('month');

                        // 5. Render
                        await this.populateSingleHeatmapWidget(
                            widgetContainer,
                            "Task status activity",
                            totalDataMap,        // Pass the MASTER map here to ensure all cells are considered
                            completionGradient,  // Fallback gradient (usually overridden by specific logic in _updateSingleCellVisuals)
                            {
                                startDate,
                                endDate,
                                completionMap,
                                upcomingMap,
                                overdueMap,
                                completionGradient,
                                upcomingGradient,
                                overdueGradient
                            },
                            'combinedTaskHeatmap'
                        );
                        break;
                    }

                    case 'goalStatusListCondensed': {
                        try {
                            // 1. Create Container (Medium/Half-Width)
                            const widgetContainer = widgetGrid.createDiv({
                                cls: 'cpwn-pm-widget-container cpwn-pm-widget-small'
                            });

                            // 2. Determine Settings
                            //const showTitle = typeof this.plugin.settings.showTaskWidgetTitles === 'boolean' ? this.plugin.settings.showTaskWidgetTitles : true;
                            //const showChevron = typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean' ? this.plugin.settings.showTaskWidgetChevrons : true;

                            const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, "Daily goals");

                            // 3. Check Collapsed State
                            if (!this.plugin.settings.collapsedWidgets) this.plugin.settings.collapsedWidgets = {};
                            const isCollapsed = this.plugin.settings.collapsedWidgets[widgetKey] || false;
                            if (isCollapsed) widgetContainer.addClass('collapsed');

                            // 4. Render Header
                            const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
                            const headerTitle = header.createDiv({ cls: 'cpwn-pm-widget-header-title' });

                            let toggleIcon = null;

                            if (showChevron) {
                                toggleIcon = headerTitle.createDiv({ cls: 'cpwn-widget-toggle-icon' });
                                setIcon(toggleIcon, 'chevron-down');
                            }

                            if (showTitle) {
                                //header.createEl('h3', { text: 'Daily goals' });
                                header.createEl('h3', { text: title })
                            }

                            // 5. Toggle Logic
                            header.addEventListener('click', async () => {
                                const currentlyCollapsed = widgetContainer.classList.toggle('collapsed');
                                this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
                                await this.plugin.saveSettings();
                                if (showChevron && toggleIcon) setIcon(toggleIcon, 'chevron-down');
                            });

                            // 6. Render Content
                            const contentWrapper = widgetContainer.createDiv({ cls: 'cpwn-widget-content' });

                            // --- DATA FETCHING ---
                            const goals = await GoalDataAggregator.getTodaysGoals(this.app, this.plugin.settings, this.allTasks);

                            // --- FIX 1: GET TRUE TOTAL POINTS (Source of Truth) ---
                            // Instantiate Tracker
                            const trackerForLevels = new GoalTracker(this.app, this.plugin.settings);

                            // Get Definitive Lifetime Total
                            const totalPoints = await GoalTracker.getLifetimePoints(
                                this.app,
                                this.plugin.settings,
                                this.allTasks
                            );

                            // --- FIX 2: RECONSTRUCT rawHistory FOR TOOLTIPS & AVERAGES ---
                            const historyObj = this.plugin.settings.goalScoreHistory || {};
                            const rawHistory = Object.keys(historyObj)
                                .sort()
                                .map(dateKey => ({
                                    date: dateKey,
                                    totalPoints: historyObj[dateKey].totalPoints || 0
                                }));


                            // --- LEVEL CALCULATION ---
                            // (trackerForLevels is already instantiated above)
                            const lifetimeTargetRaw = trackerForLevels.getLifetimeTargetPoints && trackerForLevels.getLifetimeTargetPoints();
                            const todayScore = await trackerForLevels.calculateDailyScore(moment(), this.allTasks);
                            const effectiveTarget = lifetimeTargetRaw && lifetimeTargetRaw > 0 ? lifetimeTargetRaw : 300000;

                            const LEVEL_BANDS = [
                                { frac: 1.0, title: 'Grandmaster of Flow', icon: 'infinity' },
                                { frac: 0.9, title: 'Legendary Leader', icon: 'crown' },
                                { frac: 0.8, title: 'Relentless Result', icon: 'trophy' },
                                { frac: 0.7, title: 'Task Titan', icon: 'medal' },
                                { frac: 0.6, title: 'Output Overlord', icon: 'award' },
                                { frac: 0.5, title: 'High Performer', icon: 'star' },
                                { frac: 0.4, title: 'Productivity Pro', icon: 'zap' },
                                { frac: 0.3, title: 'Goal Getter', icon: 'target' },
                                { frac: 0.22, title: 'Focused Ninja', icon: 'crosshair' },
                                { frac: 0.16, title: 'Efficiency Enthusiast', icon: 'gauge' },
                                { frac: 0.10, title: 'Daily Driver', icon: 'calendar-check' },
                                { frac: 0.06, title: 'Momentum Maker', icon: 'trending-up' },
                                { frac: 0.03, title: 'Task Tinkerer', icon: 'check-circle-2' },
                                { frac: 0.01, title: 'Routine Rookie', icon: 'clipboard-list' },
                                { frac: 0.0, title: 'Starter Spark', icon: 'sprout' }
                            ];

                            const levelsDesc = LEVEL_BANDS.map((band, idx) => ({
                                min: Math.round(band.frac * effectiveTarget),
                                title: band.title,
                                icon: band.icon,
                                level: LEVEL_BANDS.length - idx
                            })).sort((a, b) => b.min - a.min);

                            const currentLevel = levelsDesc.find(l => Number(totalPoints) >= l.min) || levelsDesc[levelsDesc.length - 1];
                            const currentIndex = levelsDesc.indexOf(currentLevel);
                            const nextLevel = currentIndex > 0 ? levelsDesc[currentIndex - 1] : { min: currentLevel.min * 1.5, title: 'Max Level' };
                            const percentage = Math.min(100, Math.max(0, ((totalPoints - currentLevel.min) / (nextLevel.min - currentLevel.min)) * 100));


                            // --- GENERATE PROJECTION TEXT & HEADLINE (Required for Tooltip) ---
                            let projectionText = '';
                            {
                                // --- FIX 3: CLEAN DAILY AVERAGE ---
                                let dailyAverage = 0;

                                // We use 'rawHistory' which we reconstructed above from settings
                                if (Array.isArray(rawHistory) && rawHistory.length > 0) {
                                    // Get last 7 days from sorted array
                                    const recent = rawHistory.slice(-7);
                                    let sum = 0;
                                    recent.forEach(d => sum += (d.totalPoints || 0));
                                    dailyAverage = sum / recent.length;
                                }

                                const pointsRemaining = Math.max(0, nextLevel.min - totalPoints);
                                if (dailyAverage > 0) {
                                    const daysToNext = Math.ceil(pointsRemaining / dailyAverage);
                                    const projectedDate = moment().add(daysToNext, 'days').format('MMM Do');
                                    const avgRounded = Math.round(dailyAverage);

                                    let headline;
                                    if (avgRounded < 75) {
                                        headline = `Nice and steady. averaging ~${avgRounded} pts/day.`;
                                    } else if (avgRounded < 175) {
                                        headline = `Great momentum! averaging ~${avgRounded} pts/day.`;
                                    } else if (avgRounded < 275) {
                                        headline = `You're on fire! averaging ~${avgRounded} pts/day.`;
                                    } else {
                                        headline = `Absolutely crushing it at ~${avgRounded} pts/day.`;
                                    }

                                    const paceLine = projectedDate ? `At this pace, you'll level up on ${projectedDate}.` : `Keep going—every day moves you closer.`;
                                    const distanceLine = pointsRemaining > 0 ? `You're only ${pointsRemaining.toLocaleString()} points away!` : `You've already reached this tier—enjoy the win!`;

                                    projectionText =
                                        `\nLevel: ${currentLevel.level} of ${LEVEL_BANDS.length}\n` +
                                        `Current: ${totalPoints.toLocaleString()} pts\n` +
                                        `Next: ${nextLevel.title} (${nextLevel.min.toLocaleString()} pts)\n\n` +
                                        `${headline}\n` +
                                        `${paceLine}\n` +
                                        `${distanceLine}`;
                                } else {
                                    projectionText = `\nLevel: ${currentLevel.level} of ${LEVEL_BANDS.length}\nCurrent: ${totalPoints.toLocaleString()} pts\nNext: ${nextLevel.title}\n\nComplete some tasks to see your estimated level-up date!`;
                                }
                            }

                            // --- RENDER CONDENSED LAYOUT ---
                            const splitContainer = contentWrapper.createDiv({ cls: 'cpwn-goal-split-container condensed' });

                            // Left Summary
                            const listEl = splitContainer.createDiv({ cls: 'cpwn-goal-list-left' });

                            if (this.plugin.settings.vacationModeGlobal) {
                                // Show Vacation Icon
                                const iconContainer = listEl.createDiv({
                                    cls: 'cpwn-summary-icon-rest'
                                });
                                setIcon(iconContainer, 'plane');

                                listEl.createDiv({
                                    cls: 'cpwn-summary-sub',
                                    text: 'On Vacation'
                                });
                            } else {
                                const totalGoals = goals.length;
                                const offGoalsCount = goals.filter(g => !g.isActiveToday).length;
                                const metCount = goals.filter(g => g.isActiveToday && g.isMet).length;

                                if (offGoalsCount === totalGoals && totalGoals > 0) {
                                    // CASE A: Rest Day (All Off) -> Show Coffee Icon
                                    const iconContainer = listEl.createDiv({
                                        cls: 'cpwn-summary-icon-rest'
                                    });
                                    setIcon(iconContainer, 'coffee');

                                    listEl.createDiv({
                                        cls: 'cpwn-summary-sub',
                                        text: 'All goals off'
                                    });

                                } else {
                                    // CASE B: Normal Counting
                                    const summaryLarge = listEl.createDiv({
                                        cls: 'cpwn-summary-large',
                                        text: `${metCount}/${totalGoals}`
                                    });
                                    summaryLarge.id = 'cpwn-daily-summary-large-condensed';

                                    // Dynamic Subtext
                                    let subText = 'goals met';
                                    if (offGoalsCount > 0) {
                                        subText = `${offGoalsCount} off today`;
                                    }

                                    const summarySub = listEl.createDiv({
                                        cls: 'cpwn-summary-sub',
                                        text: subText
                                    });
                                    summarySub.id = 'cpwn-daily-summary-sub-condensed';
                                }
                            }

                            // Right Ring
                            const levelCol = splitContainer.createDiv({ cls: 'cpwn-goal-level-right' });
                            const size = 60;
                            const stroke = 4;
                            const r = (size - stroke) / 2;
                            const circ = 2 * Math.PI * r;
                            const offset = circ - (percentage / 100) * circ;

                            const svgWrapper = levelCol.createDiv({ cls: 'cpwn-level-circle-wrapper' });
                            svgWrapper.id = 'cpwn-daily-level-ring-condensed';
                            const svgNs = 'http://www.w3.org/2000/svg';
                            const svgEl = document.createElementNS(svgNs, 'svg');
                            svgEl.setAttribute('width', String(size));
                            svgEl.setAttribute('height', String(size));
                            svgEl.style.transform = 'rotate(-90deg)';

                            const bgCircle = document.createElementNS(svgNs, 'circle');
                            bgCircle.setAttribute('cx', String(size / 2)); bgCircle.setAttribute('cy', String(size / 2)); bgCircle.setAttribute('r', String(r));
                            bgCircle.setAttribute('stroke', 'var(--background-modifier-border)'); bgCircle.setAttribute('stroke-width', String(stroke)); bgCircle.setAttribute('fill', 'none');
                            svgEl.appendChild(bgCircle);

                            const progCircle = document.createElementNS(svgNs, 'circle');
                            progCircle.setAttribute('cx', String(size / 2)); progCircle.setAttribute('cy', String(size / 2)); progCircle.setAttribute('r', String(r));
                            progCircle.setAttribute('stroke', 'var(--text-accent)'); progCircle.setAttribute('stroke-width', String(stroke)); progCircle.setAttribute('fill', 'none');
                            progCircle.style.strokeDasharray = `${circ}`; progCircle.style.strokeDashoffset = `${offset}`;
                            svgEl.appendChild(progCircle);
                            svgWrapper.appendChild(svgEl);

                            const iconInner = svgWrapper.createDiv({ cls: 'cpwn-level-icon-inner' });
                            iconInner.id = 'cpwn-daily-level-icon-condensed';
                            setIcon(iconInner, currentLevel.icon || 'sprout');

                            let goalTooltipEl = null;

                            const buildTooltipContent = (
                                scoreIn = todayScore,
                                levelIn = currentLevel,
                                pointsIn = totalPoints,
                                historyIn = rawHistory
                            ) => {
                                const todayScore = scoreIn;
                                const currentLevel = levelIn;
                                const totalPoints = pointsIn;
                                const rawHistory = historyIn;

                                document.querySelectorAll('.cpwn-goal-tooltip').forEach(el => el.remove());

                                if (!goalTooltipEl) {
                                    goalTooltipEl = document.body.createDiv({ cls: 'cpwn-goal-tooltip' });
                                }
                                goalTooltipEl.empty();

                                const header = goalTooltipEl.createDiv({ cls: 'cpwn-goal-tooltip-header' });

                                // Mini Ring
                                const ringWrapper = header.createDiv({ cls: 'cpwn-goal-tooltip-ring-wrapper' });
                                const miniSize = 28; const miniStroke = 3;
                                const miniR = (miniSize - miniStroke) / 2;
                                const miniCirc = 2 * Math.PI * miniR;
                                const miniOffset = miniCirc - (percentage / 100) * miniCirc;

                                const miniSvg = document.createElementNS(svgNs, 'svg');
                                miniSvg.setAttribute('width', String(miniSize)); miniSvg.setAttribute('height', String(miniSize));
                                miniSvg.style.transform = 'rotate(-90deg)';

                                const miniBg = document.createElementNS(svgNs, 'circle');
                                miniBg.setAttribute('cx', String(miniSize / 2)); miniBg.setAttribute('cy', String(miniSize / 2));
                                miniBg.setAttribute('r', String(miniR)); miniBg.setAttribute('stroke', 'var(--background-modifier-border)');
                                miniBg.setAttribute('stroke-width', String(miniStroke)); miniBg.setAttribute('fill', 'var(--background-primary)');
                                miniSvg.appendChild(miniBg);

                                const miniProg = document.createElementNS(svgNs, 'circle');
                                miniProg.setAttribute('cx', String(miniSize / 2)); miniProg.setAttribute('cy', String(miniSize / 2));
                                miniProg.setAttribute('r', String(miniR)); miniProg.setAttribute('stroke', 'var(--text-accent)');
                                miniProg.setAttribute('stroke-width', String(miniStroke)); miniProg.setAttribute('fill', 'none');
                                miniProg.style.strokeDasharray = `${miniCirc}`; miniProg.style.strokeDashoffset = `${miniOffset}`;
                                miniSvg.appendChild(miniProg);
                                ringWrapper.appendChild(miniSvg);

                                const ringIcon = ringWrapper.createDiv({ cls: 'cpwn-goal-tooltip-ring-icon' });
                                setIcon(ringIcon, currentLevel.icon || 'sprout');

                                header.createDiv({ cls: 'cpwn-goal-tooltip-title', text: currentLevel.title });

                                const body = goalTooltipEl.createDiv({ cls: 'cpwn-goal-tooltip-body' });

                                if (todayScore && todayScore.breakdown) {
                                    const bd = todayScore.breakdown;
                                    const breakdownDiv = goalTooltipEl.createDiv({ cls: 'cpwn-goal-breakdown' });
                                    breakdownDiv.style.marginTop = '12px';
                                    breakdownDiv.style.borderTop = '1px solid var(--background-modifier-border)';
                                    breakdownDiv.style.paddingTop = '8px';

                                    const makeRow = (label, pts, icon) => {
                                        const row = breakdownDiv.createDiv({ cls: 'cpwn-breakdown-row' });
                                        row.style.display = 'flex';
                                        row.style.justifyContent = 'space-between';
                                        row.style.alignItems = 'center';
                                        row.style.fontSize = '0.9em';
                                        row.style.marginBottom = '4px';

                                        const left = row.createDiv();
                                        left.style.display = 'flex';
                                        left.style.alignItems = 'center';
                                        left.style.gap = '6px';

                                        if (icon) {
                                            const iconSpan = left.createSpan({ cls: 'cpwn-bd-icon' });
                                            setIcon(iconSpan, icon);
                                            iconSpan.style.display = 'flex';
                                        }

                                        left.createSpan({ text: label });

                                        const right = row.createDiv({ cls: 'cpwn-bd-pts', text: `+${pts}` });
                                        if (pts > 0) right.style.color = 'var(--text-accent)';
                                        else right.style.color = 'var(--text-muted)';
                                    };

                                    if (bd.goals !== 0) makeRow("Goals", bd.goals, "target");
                                    if (bd.allMet > 0) makeRow("All Met Bonus", bd.allMet, "star");
                                    if (bd.streak > 0) makeRow("Streak Bonus", bd.streak, "flame");
                                    if (bd.multiplier > 0) makeRow("Multiplier", bd.multiplier, "zap");

                                    const totalRow = breakdownDiv.createDiv({ cls: 'cpwn-breakdown-total' });
                                    totalRow.style.display = 'flex';
                                    totalRow.style.justifyContent = 'space-between';
                                    totalRow.style.fontWeight = 'bold';
                                    totalRow.style.marginTop = '6px';
                                    totalRow.style.borderTop = '1px dashed var(--background-modifier-border)';
                                    totalRow.style.paddingTop = '4px';
                                    totalRow.createDiv({ text: "Today's Total" });
                                    totalRow.createDiv({ text: `${todayScore.totalPoints}`, style: 'color: var(--text-accent)' });
                                }

                                projectionText.split('\n').forEach(line => {
                                    const trimmed = line.trim();
                                    if (!trimmed) {
                                        body.createDiv({ cls: 'cpwn-goal-tooltip-spacer' });
                                        return;
                                    }
                                    if (trimmed.startsWith('At this pace')) {
                                        body.createDiv({ cls: 'cpwn-goal-tooltip-spacer-large' });
                                    }
                                    const isEmphasis = trimmed.startsWith('Level:') || trimmed.startsWith('Current:') || trimmed.startsWith('Next:') || trimmed.startsWith('Nice and steady') || trimmed.startsWith('Good momentum') || trimmed.startsWith("You're on fire") || trimmed.startsWith('Absolutely crushing');
                                    body.createDiv({
                                        cls: isEmphasis ? 'cpwn-goal-tooltip-line-strong' : 'cpwn-goal-tooltip-line',
                                        text: trimmed
                                    });
                                });
                            };

                            const positionTooltip = (evt) => {
                                if (!goalTooltipEl) return;
                                const padding = 12;
                                let x = evt.clientX + padding;
                                let y = evt.clientY + padding;
                                const rect = goalTooltipEl.getBoundingClientRect();
                                if (x + rect.width + padding > window.innerWidth) x = evt.clientX - rect.width - padding;
                                if (y + rect.height + padding > window.innerHeight) y = evt.clientY - rect.height - padding;
                                goalTooltipEl.style.left = `${x}px`;
                                goalTooltipEl.style.top = `${y}px`;
                            };

                            svgWrapper.addEventListener('mouseenter', (evt) => {
                                if (svgWrapper._freshData) {
                                    const data = svgWrapper._freshData;
                                    buildTooltipContent(data.todayScore, data.currentLevel, data.totalPoints, data.rawHistory);
                                } else {
                                    buildTooltipContent(todayScore, currentLevel, totalPoints, rawHistory);
                                }
                                requestAnimationFrame(() => {
                                    if (!goalTooltipEl) return;
                                    goalTooltipEl.style.opacity = '1';
                                    goalTooltipEl.style.pointerEvents = 'none';
                                    positionTooltip(evt);
                                });
                            });

                            svgWrapper.addEventListener('mousemove', (evt) => {
                                positionTooltip(evt);
                            });

                            svgWrapper.addEventListener('mouseleave', () => {
                                if (goalTooltipEl) {
                                    goalTooltipEl.style.opacity = '0';
                                    goalTooltipEl.remove();
                                    goalTooltipEl = null;
                                }
                            });
                        } catch (err) {
                            console.error(`❌ [ERROR] Failed to render widget ${widgetKey}:`, err);
                            console.error(err.stack);
                            if (widgetGrid) {
                                const errorBox = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-error' });
                                errorBox.createDiv({ text: `Error rendering ${widgetKey}` });
                                errorBox.createDiv({ text: err.message, cls: 'error-details' });
                            }
                        }
                        break;
                    }

                    case 'weeklyGoalPointsCondensed': {
                        try {
                            // 1. Create Container (Medium/Half-Width)
                            const widgetContainer = widgetGrid.createDiv({
                                cls: 'cpwn-pm-widget-container cpwn-pm-widget-small'
                            });
                            widgetContainer.id = 'cpwn-weekly-momentum-widget-condensed';

                            // 2. Determine Settings
                            //const showTitle = typeof this.plugin.settings.showTaskWidgetTitles === 'boolean' ? this.plugin.settings.showTaskWidgetTitles : true;
                            //const showChevron = typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean' ? this.plugin.settings.showTaskWidgetChevrons : true;

                            const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, "Week goal momentum");

                            // 3. Check Collapsed State
                            if (!this.plugin.settings.collapsedWidgets) {
                                this.plugin.settings.collapsedWidgets = {};
                            }
                            const isCollapsed = this.plugin.settings.collapsedWidgets[widgetKey] || false;
                            if (isCollapsed) widgetContainer.addClass('collapsed');

                            // 4. Render Header
                            const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
                            const headerTitle = header.createDiv({ cls: 'cpwn-pm-widget-header-title' });

                            let toggleIcon = null;
                            if (showChevron) {
                                toggleIcon = headerTitle.createDiv({ cls: 'cpwn-widget-toggle-icon' });
                                setIcon(toggleIcon, 'chevron-down');
                            }

                            if (showTitle) {
                                //header.createEl('h3', { text: 'Week goal momentum' });
                                header.createEl('h3', { text: title });
                            }

                            // 5. Toggle Logic
                            header.addEventListener('click', async () => {
                                const currentlyCollapsed = widgetContainer.classList.toggle('collapsed');
                                this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
                                await this.plugin.saveSettings();
                                if (showChevron && toggleIcon) {
                                    setIcon(toggleIcon, 'chevron-down');
                                }

                                if (!widgetContainer.classList.contains('collapsed')) {
                                    await this.updateMomentumWidget();
                                }
                            });

                            // 6. Render Content
                            const contentWrapper = widgetContainer.createDiv({
                                cls: 'cpwn-widget-content'
                            });

                            // --- DATA FETCHING ---
                            const historySettings = { ...this.plugin.settings };

                            // FIX: Get TRUE Lifetime Total (Source of Truth)
                            // We replace the faulty manual summation with the robust method.
                            const lifetimeTotal = await GoalTracker.getLifetimePoints(
                                this.app,
                                historySettings,
                                this.allTasks
                            );

                            // Generate Weekly Data (Backwards Calculation)
                            const labels = [];
                            const dataPoints = [];
                            const breakdowns = [];

                            const tracker = new GoalTracker(this.app, historySettings);

                            let currentRunningTotal = lifetimeTotal;
                            const today = moment();

                            for (let i = 0; i < 7; i++) {
                                const date = today.clone().subtract(i, 'days');

                                labels.unshift(date.format('dd'));
                                dataPoints.unshift(currentRunningTotal);

                                const dailyRes = await tracker.calculateDailyScore(date, this.allTasks);

                                breakdowns.unshift(dailyRes.breakdown || { goals: 0, allMet: 0, streak: 0, multiplier: 0 });

                                currentRunningTotal -= dailyRes.totalPoints;
                            }

                            // Construct chartDataObj
                            const chartDataObj = {
                                labels: labels,
                                breakdowns: breakdowns,
                                datasets: [
                                    {
                                        label: 'Week goal momentum',
                                        breakdowns: breakdowns,
                                        data: dataPoints,
                                        borderColor: 'var(--text-accent)',
                                        backgroundColor: 'rgba(var(--text-accent-rgb), 0.1)',
                                        borderWidth: 2,
                                        fill: true,
                                        tension: 0.4,
                                        pointRadius: 3
                                    }
                                ]
                            };

                            // 7. Render
                            const renderer = new CssChartRenderer(contentWrapper);
                            renderer.renderWeeklyGoalMomentum(chartDataObj, { labelClass: 'cpwn-axis-label-large' });

                        } catch (err) {
                            console.error(`❌ [ERROR] Failed to render widget ${widgetKey}:`, err);
                            console.error(err.stack);

                            if (widgetGrid) {
                                const errorBox = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-error' });
                                errorBox.createDiv({ text: `Error rendering ${widgetKey}` });
                                errorBox.createDiv({ text: err.message, cls: 'error-details' });
                            }
                        }
                        break;
                    }

                    case 'weeklyGoalPoints':
                    case 'goalStatusList': {

                        const devDebug = false;
                        if (devDebug) console.log(`🎯 [DEBUG] Starting render for widget: ${widgetKey}`);

                        try {

                            // 1. Create Container
                            const widgetContainer = widgetGrid.createDiv({
                                cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium'
                            });

                            if (widgetKey === 'weeklyGoalPoints') {
                                widgetContainer.id = 'cpwn-weekly-momentum-widget';
                            }


                            const defaultTitle = widgetKey === 'weeklyGoalPoints' ? 'Week goal momentum' : 'Daily goals';

                            const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, defaultTitle);

                            // 2. Determine Settings
                            /* const showTitle =
                                 typeof this.plugin.settings.showTaskWidgetTitles === 'boolean'
                                     ? this.plugin.settings.showTaskWidgetTitles
                                     : true;
                             const showChevron =
                                 typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean'
                                     ? this.plugin.settings.showTaskWidgetChevrons
                                     : true;
                             */

                            // 3. Check Collapsed State
                            if (!this.plugin.settings.collapsedWidgets) {
                                this.plugin.settings.collapsedWidgets = {};
                            }
                            const isCollapsed = this.plugin.settings.collapsedWidgets[widgetKey] || false;
                            if (isCollapsed) widgetContainer.addClass('collapsed');

                            // 4. Render Header
                            const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
                            const headerTitle = header.createDiv({ cls: 'cpwn-pm-widget-header-title' });

                            let toggleIcon = null;
                            if (showChevron) {
                                toggleIcon = headerTitle.createDiv({ cls: 'cpwn-widget-toggle-icon' });
                                setIcon(toggleIcon, 'chevron-down');
                                //setIcon(toggleIcon, isCollapsed ? 'chevron-right' : 'chevron-down');
                            }

                            if (showTitle) {
                                // Use the resolved 'title' variable (which is either the custom one or the default one)
                                //const titleEl = headerTitle.createDiv({ cls: 'cpwn-widget-title' });
                                header.createEl('h3', { text: title });
                            }
                            /*if (showTitle) {
                                const titleText =
                                    widgetKey === 'weeklyGoalPoints' ? 'Week goal momentum' : 'Daily goals';
                                header.createDiv({ cls: 'cpwn-widget-title' }).setText(titleText);
                            }*/

                            // 5. Toggle Logic
                            header.addEventListener('click', async () => {
                                const currentlyCollapsed = widgetContainer.classList.toggle('collapsed');
                                this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
                                await this.plugin.saveSettings();
                                if (showChevron && toggleIcon) {
                                    setIcon(toggleIcon, 'chevron-down');
                                }
                                if (!widgetContainer.classList.contains('collapsed')) {
                                    // Widget was just expanded, re-render momentum
                                    await this.updateMomentumWidget();
                                }
                            });

                            // 6. Render Content
                            const contentWrapper = widgetContainer.createDiv({
                                cls: 'cpwn-widget-content'
                            });

                            // ---------------------------------------------------------------------
                            // WEEKLY MOMENTUM WIDGET
                            // ---------------------------------------------------------------------
                            if (widgetKey === 'weeklyGoalPoints') {

                                if (devDebug) console.log('🎯 [DEBUG] Entering weeklyGoalPoints logic');

                                const beforeCount =
                                    Object.keys(this.plugin.settings.goalScoreHistory || {}).length;

                                // FIX 1: Create a settings object that forces vacation mode OFF
                                const historySettings = { ...this.plugin.settings };

                                if (devDebug) console.log('🎯 [DEBUG] Fetching history...');


                                const lifetimeTotal = await GoalTracker.getLifetimePoints(
                                    this.app,
                                    historySettings,
                                    this.allTasks
                                );


                                // 2. Generate Weekly Data (Backwards from Total)
                                const labels = [];
                                const dataPoints = [];
                                const breakdowns = [];

                                // 3: Initialize GoalTracker with 'historySettings'
                                // This ensures it can calculate past days' scores even if Vacation Mode is ON today.
                                // const tracker = new GoalTracker(this.app, historySettings);
                                const tracker = new GoalTracker(this.app, historySettings);


                                let currentRunningTotal = lifetimeTotal;
                                const today = moment();

                                for (let i = 0; i < 7; i++) {
                                    const date = today.clone().subtract(i, 'days');

                                    labels.unshift(date.format('ddd'));
                                    dataPoints.unshift(currentRunningTotal);

                                    const dailyRes = await tracker.calculateDailyScore(date, this.allTasks);

                                    breakdowns.unshift(dailyRes.breakdown || { goals: 0, allMet: 0, streak: 0, multiplier: 0 });

                                    currentRunningTotal -= dailyRes.totalPoints;
                                }

                                // 3. Construct chartDataObj
                                const chartDataObj = {
                                    labels: labels,
                                    breakdowns: breakdowns,
                                    datasets: [
                                        {
                                            label: 'Week goal momentum',
                                            data: dataPoints,
                                            borderColor: 'var(--text-accent)',
                                            backgroundColor: 'rgba(var(--text-accent-rgb), 0.1)',
                                            borderWidth: 2,
                                            fill: true,
                                            tension: 0.4,
                                            pointRadius: 3
                                        }
                                    ]
                                };

                                // 4. Render

                                if (devDebug) console.log('🎯 [DEBUG] Rendering chart...');

                                const renderer = new CssChartRenderer(contentWrapper);
                                renderer.renderWeeklyGoalMomentum(chartDataObj);


                                if (devDebug) console.log('🎯 [DEBUG] Week goal momentum rendered successfully');
                            }

                            // ---------------------------------------------------------------------
                            // DAILY GOALS + LEVEL RING
                            // ---------------------------------------------------------------------
                            else if (widgetKey === 'goalStatusList') {

                                if (devDebug) console.log('🎯 [DEBUG] Entering goalStatusList logic');
                                if (devDebug) console.log('🎯 [DEBUG] Fetching today\'s goals...');

                                /*const goals = await GoalDataAggregator.getTodaysGoals(
                                    this.app,
                                    this.plugin.settings,
                                    this.allTasks
                                );*/

                                let goals = [];
                                try {
                                    if (devDebug) console.log('🎯 [DEBUG] Fetching today\'s goals...');
                                    // WRAPPED IN TRY/CATCH TO CATCH AGGREGATOR CRASHES
                                    goals = await GoalDataAggregator.getTodaysGoals(
                                        this.app,
                                        this.plugin.settings,
                                        this.allTasks
                                    );
                                    if (devDebug) console.log(`🎯 [DEBUG] Goals fetched successfully. Count: ${goals ? goals.length : 'null'}`);
                                } catch (goalError) {
                                    if (devDebug) console.error('❌ [DEBUG] CRASH in GoalDataAggregator.getTodaysGoals:', goalError);
                                    // Optional: Fallback to empty goals so the widget still renders "No goals set"
                                    goals = [];
                                }

                                if (devDebug) console.log('🎯 [DEBUG] Today\'s goals fetched:', goals);

                                // --- Get Points History ---
                                // 1. Instantiate Tracker
                                const trackerForLevels = new GoalTracker(this.app, this.plugin.settings);

                                // 2. Get Definitive Lifetime Total
                                const totalPoints = await GoalTracker.getLifetimePoints(
                                    this.app,
                                    this.plugin.settings,
                                    this.allTasks
                                );

                                const historyObj = this.plugin.settings.goalScoreHistory || {};
                                const rawHistory = Object.keys(historyObj)
                                    .sort()
                                    .map(dateKey => ({
                                        date: dateKey,
                                        totalPoints: historyObj[dateKey].totalPoints || 0
                                        // Add breakdown if your tooltips need it, but usually totalPoints is enough for the simple chart
                                    }));

                                const lifetimeTargetRaw = trackerForLevels.getLifetimeTargetPoints && trackerForLevels.getLifetimeTargetPoints();
                                const todayScore = await trackerForLevels.calculateDailyScore(moment(), this.allTasks);

                                const effectiveTarget =
                                    lifetimeTargetRaw && lifetimeTargetRaw > 0 ? lifetimeTargetRaw : 300000;

                                const LEVEL_BANDS = [
                                    { frac: 1.0, title: 'Grandmaster of Flow', icon: 'infinity' },
                                    { frac: 0.9, title: 'Legendary Leader', icon: 'crown' },
                                    { frac: 0.8, title: 'Relentless Result', icon: 'trophy' },
                                    { frac: 0.7, title: 'Task Titan', icon: 'medal' },
                                    { frac: 0.6, title: 'Output Overlord', icon: 'award' },
                                    { frac: 0.5, title: 'High Performer', icon: 'star' },
                                    { frac: 0.4, title: 'Productivity Pro', icon: 'zap' },
                                    { frac: 0.3, title: 'Goal Getter', icon: 'target' },
                                    { frac: 0.22, title: 'Focused Ninja', icon: 'crosshair' },
                                    { frac: 0.16, title: 'Efficiency Enthusiast', icon: 'gauge' },
                                    { frac: 0.10, title: 'Daily Driver', icon: 'calendar-check' },
                                    { frac: 0.06, title: 'Momentum Maker', icon: 'trending-up' },
                                    { frac: 0.03, title: 'Task Tinkerer', icon: 'check-circle-2' },
                                    { frac: 0.01, title: 'Routine Rookie', icon: 'clipboard-list' },
                                    { frac: 0.0, title: 'Starter Spark', icon: 'sprout' }
                                ];

                                const levelsDesc = LEVEL_BANDS
                                    .map((band, idx) => ({
                                        min: Math.round(band.frac * effectiveTarget),
                                        title: band.title,
                                        icon: band.icon,
                                        level: LEVEL_BANDS.length - idx
                                    }))
                                    .sort((a, b) => b.min - a.min);

                                // 2. Find current level
                                const currentLevel =
                                    levelsDesc.find(l => Number(totalPoints) >= l.min) ||
                                    levelsDesc[levelsDesc.length - 1];

                                // 3. Find next level
                                const currentIndex = levelsDesc.indexOf(currentLevel);
                                const nextLevel =
                                    currentIndex > 0
                                        ? levelsDesc[currentIndex - 1]
                                        : { min: currentLevel.min * 1.5, title: 'Max Level' };

                                // 4. Calculate Percentage within current level
                                const pointsInLevel = totalPoints - currentLevel.min;
                                const pointsNeededForLevel = nextLevel.min - currentLevel.min;
                                const percentage = Math.min(
                                    100,
                                    Math.max(0, (pointsInLevel / pointsNeededForLevel) * 100)
                                );

                                // 5. Daily average (last 7 days)
                                let dailyAverage = 0;
                                let projectionText = 'Start completing tasks to generate a projection!';

                                // --- Clean Daily Average Calculation ---
                                // const historyObj = this.plugin.settings.goalScoreHistory || {};
                                const sortedDays = Object.keys(historyObj).sort();
                                const recentDays = sortedDays.slice(-7);

                                if (recentDays.length > 0) {
                                    let sumRecent = 0;
                                    recentDays.forEach(dateKey => {
                                        sumRecent += (historyObj[dateKey].totalPoints || 0);
                                    });
                                    dailyAverage = sumRecent / recentDays.length;
                                }


                                // 6. Generate Motivating Message (tiered)
                                let tooltipIcon = 'circle';
                                let tooltipIconColor = 'var(--text-muted)';

                                {
                                    const pointsRemaining = Math.max(0, nextLevel.min - totalPoints);

                                    if (dailyAverage > 0) {
                                        const daysToNext = Math.ceil(pointsRemaining / dailyAverage);
                                        const projectedDate = moment()
                                            .add(daysToNext, 'days')
                                            .format('MMM Do');

                                        const avgRounded = Math.round(dailyAverage);

                                        let headline;
                                        if (avgRounded < 75) {
                                            headline = `Nice and steady. averaging ~${avgRounded} pts/day.`;
                                            tooltipIcon = 'circle';
                                            tooltipIconColor = 'var(--text-muted)';
                                        } else if (avgRounded < 175) {
                                            headline = `Great momentum! averaging ~${avgRounded} pts/day.`;
                                            tooltipIcon = 'trending-up';
                                            tooltipIconColor = 'var(--text-accent)';
                                        } else if (avgRounded < 275) {
                                            headline = `You're on fire! averaging ~${avgRounded} pts/day.`;
                                            tooltipIcon = 'flame';
                                            tooltipIconColor = 'var(--color-orange)';
                                        } else {
                                            headline = `Absolutely crushing it at ~${avgRounded} pts/day.`;
                                            tooltipIcon = 'rocket';
                                            tooltipIconColor = 'var(--color-green)';
                                        }

                                        const paceLine = projectedDate
                                            ? `At this pace, you'll level up on ${projectedDate}.`
                                            : `Keep going—every day moves you closer.`;

                                        const distanceLine =
                                            pointsRemaining > 0
                                                ? `You're only ${pointsRemaining.toLocaleString()} points away!`
                                                : `You've already reached this tier—enjoy the win!`;

                                        projectionText =
                                            `\nLevel: ${currentLevel.level} of ${LEVEL_BANDS.length}\n` +
                                            `Current: ${totalPoints.toLocaleString()} pts\n` +
                                            `Next: ${nextLevel.title} (${nextLevel.min.toLocaleString()} pts)\n\n` +
                                            `${headline}\n` +
                                            `${paceLine}\n` +
                                            `${distanceLine}`;
                                    } else {
                                        projectionText =
                                            `\nLevel: ${currentLevel.level} of ${LEVEL_BANDS.length}\n` +
                                            `Current: ${totalPoints.toLocaleString()} pts\n` +
                                            `Next: ${nextLevel.title}\n\n` +
                                            `Complete some tasks to see your estimated level-up date!`;
                                        tooltipIcon = 'info';
                                        tooltipIconColor = 'var(--text-muted)';
                                    }
                                }

                                // 7. Render Layout

                                if (devDebug) console.log('🎯 [DEBUG] Rendering layout...');
                                const splitContainer = contentWrapper.createDiv({
                                    cls: 'cpwn-goal-split-container'
                                });

                                // Left: list of goals
                                const listEl = splitContainer.createDiv({ cls: 'cpwn-goal-list-left' });
                                //if (this.plugin.settings.vacationModeGlobal) {
                                const isVacationEffective = this.plugin.settings.vacationModeGlobal || (goals.length > 0 && goals[0].isVacationToday);

                                if (isVacationEffective) {
                                    // Vacation mode ON: show override message
                                    // Show Vacation Icon
                                    const iconContainer = listEl.createDiv({
                                        cls: 'cpwn-summary-icon-rest' // Reuse the same large icon class
                                    });
                                    //const vacationIcons = ['plane', 'palmtree', 'sun', 'umbrella', 'camera', 'map', 'tent', 'waves'];
                                    const vacationIcons = [
                                        'plane',
                                        'palmtree',
                                        'sun',
                                        'camera',
                                        'map',
                                        'tent',
                                        'waves',
                                        'sailboat',    // Sailing
                                        'compass',      // Exploration
                                        'binoculars',   // Sightseeing
                                        'luggage',       // Travel
                                        'caravan',       // Road trip [web:35]
                                        'mountain',      // Hiking/Nature
                                        'sofa',          // Staycation/Rest [web:34]
                                        'party-popper'   // Celebration
                                    ];

                                    // Pick a random one
                                    const randomIcon = vacationIcons[Math.floor(Math.random() * vacationIcons.length)];

                                    // Set it
                                    setIcon(iconContainer, randomIcon);


                                    listEl.createDiv({
                                        text: 'All goals paused, enjoy your break',
                                        cls: 'cpwn-vacation-banner'
                                    });

                                } else if (goals.length === 0) {
                                    listEl.createDiv({
                                        text: 'No goals set.',
                                        cls: 'cpwn-muted-text'
                                    });
                                } else {
                                    goals.forEach(g => {


                                        const row = listEl.createDiv({ cls: 'cpwn-goal-row' });
                                        row.dataset.goalId = g.id;
                                        row.classList.add('cpwn-goal-widget');

                                        const left = row.createDiv({ cls: 'cpwn-goal-left' });
                                        const iconSpan = left.createSpan({ cls: 'cpwn-goal-icon' });

                                        // CHECK IF ACTIVE TODAY
                                        if (!g.isActiveToday) {
                                            row.addClass('cpwn-goal-inactive'); // Add class for styling

                                            // Render "Rest Day" Icon instead of Checkbox
                                            setIcon(iconSpan, 'coffee'); // 'coffee' or 'moon' or 'pause-circle'
                                            iconSpan.setAttribute('aria-label', 'Rest day');

                                            // Render Title (Dimmed)
                                            const titleEl = left.createDiv({ cls: 'cpwn-goal-title', text: g.name });

                                            // Render "Off" Badge instead of progress
                                            const badge = row.createDiv({ cls: 'cpwn-goal-rest-badge', text: 'Off' });

                                            return; // Skip the rest of the rendering for this goal
                                        }

                                        setIcon(iconSpan, g.isMet ? 'square-check' : 'square');
                                        iconSpan.addClass(g.isMet ? 'is-completed' : 'is-incomplete');

                                        const textContainer = left.createDiv({
                                            cls: 'cpwn-goal-text'
                                        });
                                        const titleRow = textContainer.createDiv({
                                            cls: 'cpwn-goal-title-row'
                                        });
                                        titleRow.createSpan({
                                            text: g.name,
                                            cls: 'cpwn-goal-title'
                                        });
                                        if (g.type !== 'note-created') {
                                            titleRow.createSpan({
                                                text: ` (${g.current || 0}/${g.target})`,
                                                cls: 'cpwn-goal-count-inline'
                                            });
                                        }
                                        const right = row.createDiv({ cls: 'cpwn-goal-right' });
                                        const ptsClass =
                                            g.points < 0 ? 'cpwn-points-neg' : 'cpwn-points-pos';
                                        right.createSpan({
                                            text: g.points > 0 ? `+${g.points}` : `${g.points}`,
                                            cls: `cpwn-goal-points ${ptsClass}`
                                        });
                                    });
                                }

                                // Right: Level Circle with Tooltip
                                const levelCol = splitContainer.createDiv({
                                    cls: 'cpwn-goal-level-right'
                                });


                                const size = 60;
                                const stroke = 4;
                                const r = (size - stroke) / 2;
                                const circ = 2 * Math.PI * r;
                                const offset = circ - (percentage / 100) * circ;

                                const svgWrapper = levelCol.createDiv({ cls: 'cpwn-level-circle-wrapper' });
                                svgWrapper.id = 'cpwn-daily-level-ring';
                                // Basic aria label for accessibility; real content comes from custom tooltip
                                //svgWrapper.setAttribute('aria-label', 'Goal progress summary');

                                // Safe SVG Creation
                                const svgNs = 'http://www.w3.org/2000/svg';
                                const svgEl = document.createElementNS(svgNs, 'svg');
                                svgEl.setAttribute('width', String(size));
                                svgEl.setAttribute('height', String(size));
                                svgEl.style.transform = 'rotate(-90deg)';

                                const bgCircle = document.createElementNS(svgNs, 'circle');
                                bgCircle.setAttribute('cx', String(size / 2));
                                bgCircle.setAttribute('cy', String(size / 2));
                                bgCircle.setAttribute('r', String(r));
                                bgCircle.setAttribute('stroke', 'var(--background-modifier-border)');
                                bgCircle.setAttribute('stroke-width', String(stroke));
                                bgCircle.setAttribute('fill', 'none');
                                svgEl.appendChild(bgCircle);

                                const progCircle = document.createElementNS(svgNs, 'circle');
                                progCircle.setAttribute('cx', String(size / 2));
                                progCircle.setAttribute('cy', String(size / 2));
                                progCircle.setAttribute('r', String(r));
                                progCircle.setAttribute('stroke', 'var(--text-accent)');
                                progCircle.setAttribute('stroke-width', String(stroke));
                                progCircle.setAttribute('fill', 'none');
                                progCircle.style.strokeDasharray = `${circ}`;
                                progCircle.style.strokeDashoffset = `${offset}`;
                                progCircle.style.transition = 'stroke-dashoffset 0.5s ease';
                                svgEl.appendChild(progCircle);

                                svgWrapper.appendChild(svgEl);

                                // Icon Inner (center of ring)
                                const iconInner = svgWrapper.createDiv({ cls: 'cpwn-level-icon-inner' });
                                setIcon(iconInner, currentLevel.icon || 'sprout');

                                // Level Title under ring
                                const titleEl = levelCol.createDiv({
                                    text: currentLevel.title,
                                    cls: 'cpwn-level-title-text'
                                });
                                titleEl.id = 'cpwn-daily-level-title-condensed';

                                // -----------------------------------------
                                // Custom tooltip styled like popup
                                // -----------------------------------------
                                let goalTooltipEl = null;

                                const buildTooltipContent = (
                                    scoreIn = todayScore,
                                    levelIn = currentLevel,
                                    pointsIn = totalPoints,
                                    historyIn = rawHistory
                                ) => {
                                    // Use local variables inside the function
                                    const todayScore = scoreIn;
                                    const currentLevel = levelIn;
                                    const totalPoints = pointsIn;
                                    const rawHistory = historyIn;
                                    if (!goalTooltipEl) {
                                        goalTooltipEl = document.body.createDiv({
                                            cls: 'cpwn-goal-tooltip'
                                        });
                                    }
                                    goalTooltipEl.empty();

                                    const header = goalTooltipEl.createDiv({
                                        cls: 'cpwn-goal-tooltip-header'
                                    });

                                    // Mini progress ring that mirrors the widget icon
                                    const ringWrapper = header.createDiv({
                                        cls: 'cpwn-goal-tooltip-ring-wrapper'
                                    });

                                    const miniSize = 28;
                                    const miniStroke = 3;
                                    const miniR = (miniSize - miniStroke) / 2;
                                    const miniCirc = 2 * Math.PI * miniR;
                                    const miniOffset = miniCirc - (percentage / 100) * miniCirc;

                                    const miniSvg = document.createElementNS(svgNs, 'svg');
                                    miniSvg.setAttribute('width', String(miniSize));
                                    miniSvg.setAttribute('height', String(miniSize));
                                    miniSvg.style.transform = 'rotate(-90deg)';

                                    // Background ring
                                    const miniBg = document.createElementNS(svgNs, 'circle');
                                    miniBg.setAttribute('cx', String(miniSize / 2));
                                    miniBg.setAttribute('cy', String(miniSize / 2));
                                    miniBg.setAttribute('r', String(miniR));
                                    miniBg.setAttribute('stroke', 'var(--background-modifier-border)');
                                    miniBg.setAttribute('stroke-width', String(miniStroke));
                                    miniBg.setAttribute('fill', 'var(--background-primary)');
                                    miniSvg.appendChild(miniBg);

                                    // Progress arc
                                    const miniProg = document.createElementNS(svgNs, 'circle');
                                    miniProg.setAttribute('cx', String(miniSize / 2));
                                    miniProg.setAttribute('cy', String(miniSize / 2));
                                    miniProg.setAttribute('r', String(miniR));
                                    miniProg.setAttribute('stroke', 'var(--text-accent)');
                                    miniProg.setAttribute('stroke-width', String(miniStroke));
                                    miniProg.setAttribute('fill', 'none');
                                    miniProg.style.strokeDasharray = `${miniCirc}`;
                                    miniProg.style.strokeDashoffset = `${miniOffset}`;
                                    miniSvg.appendChild(miniProg);

                                    ringWrapper.appendChild(miniSvg);

                                    // Level icon centered over the ring
                                    const ringIcon = ringWrapper.createDiv({
                                        cls: 'cpwn-goal-tooltip-ring-icon'
                                    });
                                    setIcon(ringIcon, currentLevel.icon || 'sprout');

                                    // Level title
                                    header.createDiv({
                                        cls: 'cpwn-goal-tooltip-title',
                                        text: currentLevel.title
                                    });

                                    const body = goalTooltipEl.createDiv({
                                        cls: 'cpwn-goal-tooltip-body'
                                    });

                                    if (todayScore && todayScore.breakdown) {
                                        const bd = todayScore.breakdown;
                                        const breakdownDiv = goalTooltipEl.createDiv({ cls: 'cpwn-goal-breakdown' });
                                        breakdownDiv.style.marginTop = '12px';
                                        breakdownDiv.style.borderTop = '1px solid var(--background-modifier-border)';
                                        breakdownDiv.style.paddingTop = '8px';

                                        const makeRow = (label, pts, icon) => {
                                            const row = breakdownDiv.createDiv({ cls: 'cpwn-breakdown-row' });
                                            // Ensure the row itself aligns its children (left vs right)
                                            row.style.display = 'flex';
                                            row.style.justifyContent = 'space-between';
                                            row.style.alignItems = 'center'; // Vertically center the Left vs Right groups
                                            row.style.fontSize = '0.9em';
                                            row.style.marginBottom = '4px';

                                            // LEFT SIDE: Icon + Label
                                            const left = row.createDiv();
                                            // Make this a flex container too so the Icon aligns with the Text
                                            left.style.display = 'flex';
                                            left.style.alignItems = 'center'; // Critical for Icon/Text alignment
                                            left.style.gap = '6px'; // Add a small consistent gap

                                            if (icon) {
                                                const iconSpan = left.createSpan({ cls: 'cpwn-bd-icon' });
                                                setIcon(iconSpan, icon);
                                                // Optional: ensure icon doesn't shrink
                                                iconSpan.style.display = 'flex';
                                            }

                                            // The label text
                                            left.createSpan({ text: label });

                                            // RIGHT SIDE: Points
                                            const right = row.createDiv({ cls: 'cpwn-bd-pts', text: `+${pts}` });
                                            if (pts > 0) right.style.color = 'var(--text-accent)';
                                            else right.style.color = 'var(--text-muted)';
                                        };


                                        if (bd.goals !== 0) makeRow("Goals", bd.goals, "target");
                                        if (bd.allMet > 0) makeRow("All Met Bonus", bd.allMet, "star");
                                        if (bd.streak > 0) makeRow("Streak Bonus", bd.streak, "flame");
                                        if (bd.multiplier > 0) makeRow("Multiplier", bd.multiplier, "zap");

                                        // Total for Today
                                        const totalRow = breakdownDiv.createDiv({ cls: 'cpwn-breakdown-total' });
                                        totalRow.style.display = 'flex';
                                        totalRow.style.justifyContent = 'space-between';
                                        totalRow.style.fontWeight = 'bold';
                                        totalRow.style.marginTop = '6px';
                                        totalRow.style.borderTop = '1px dashed var(--background-modifier-border)';
                                        totalRow.style.paddingTop = '4px';
                                        totalRow.createDiv({ text: "Today's Total" });
                                        totalRow.createDiv({ text: `${todayScore.totalPoints}`, style: 'color: var(--text-accent)' });
                                    }

                                    const lines = projectionText.split('\n');

                                    lines.forEach((line) => {
                                        const trimmed = line.trim();
                                        if (!trimmed) {
                                            body.createDiv({ cls: 'cpwn-goal-tooltip-spacer' });
                                            return;
                                        }

                                        // Extra gap before "At this pace..."
                                        if (trimmed.startsWith('At this pace')) {
                                            body.createDiv({ cls: 'cpwn-goal-tooltip-spacer-large' });
                                        }

                                        const isEmphasis =
                                            trimmed.startsWith('Level:') ||
                                            trimmed.startsWith('Current:') ||
                                            trimmed.startsWith('Next:') ||
                                            trimmed.startsWith('Nice and steady') ||
                                            trimmed.startsWith('Good momentum') ||
                                            trimmed.startsWith("You're on fire") ||
                                            trimmed.startsWith('Absolutely crushing');

                                        body.createDiv({
                                            cls: isEmphasis
                                                ? 'cpwn-goal-tooltip-line-strong'
                                                : 'cpwn-goal-tooltip-line',
                                            text: trimmed
                                        });
                                    });
                                };

                                const positionTooltip = (evt) => {
                                    if (!goalTooltipEl) return;

                                    const padding = 10;
                                    const viewportWidth = window.innerWidth;
                                    const viewportHeight = window.innerHeight;

                                    // 1. Get Coordinates safely (Handle Touch vs Mouse)
                                    let clientX = evt.clientX;
                                    let clientY = evt.clientY;

                                    // Fallback for touch events if clientX is missing
                                    if ((clientX === undefined || clientX === null) && evt.touches && evt.touches.length > 0) {
                                        clientX = evt.touches[0].clientX;
                                        clientY = evt.touches[0].clientY;
                                    }
                                    // Final fallback to center screen if no coordinates found
                                    if (clientX === undefined) {
                                        clientX = viewportWidth / 2;
                                        clientY = viewportHeight / 2;
                                    }

                                    // 2. Measure Tooltip
                                    const rect = goalTooltipEl.getBoundingClientRect();

                                    // 3. Initial Position (Bottom-Right of cursor)
                                    let x = clientX + padding;
                                    let y = clientY + padding;

                                    // 4. Flip Logic
                                    // Right edge overflow? Flip to left.
                                    if (x + rect.width + padding > viewportWidth) {
                                        x = clientX - rect.width - padding;
                                    }
                                    // Bottom edge overflow? Flip up.
                                    if (y + rect.height + padding > viewportHeight) {
                                        y = clientY - rect.height - padding;
                                    }

                                    // 5. Hard Clamp (Keep it on screen no matter what)
                                    // Ensure left edge is at least 'padding'
                                    x = Math.max(padding, x);
                                    // Ensure right edge doesn't overflow (move left if needed)
                                    if (x + rect.width > viewportWidth - padding) {
                                        x = viewportWidth - rect.width - padding;
                                    }

                                    // Ensure top edge is at least 'padding'
                                    y = Math.max(padding, y);
                                    // Ensure bottom edge doesn't overflow
                                    if (y + rect.height > viewportHeight - padding) {
                                        y = viewportHeight - rect.height - padding;
                                    }

                                    goalTooltipEl.style.left = `${x}px`;
                                    goalTooltipEl.style.top = `${y}px`;
                                };


                                svgWrapper.addEventListener('mouseenter', (evt) => {


                                    if (svgWrapper._freshData) {
                                        // Update the variables in the local scope with the fresh ones
                                        // Note: You might need to refactor 'buildTooltipContent' to accept arguments instead of using closures.
                                        const data = svgWrapper._freshData;
                                        // Call a builder that accepts data
                                        buildTooltipContent(data.todayScore, data.currentLevel, data.totalPoints, data.rawHistory);
                                    } else {
                                        // Fallback to initial data
                                        buildTooltipContent(todayScore, currentLevel, totalPoints, rawHistory);
                                    }
                                    requestAnimationFrame(() => {
                                        if (!goalTooltipEl) return;
                                        goalTooltipEl.style.opacity = '1';
                                        goalTooltipEl.style.pointerEvents = 'none';
                                        positionTooltip(evt);
                                    });
                                });

                                svgWrapper.addEventListener('mousemove', (evt) => {
                                    positionTooltip(evt);
                                });

                                svgWrapper.addEventListener('mouseleave', () => {
                                    if (goalTooltipEl) {
                                        goalTooltipEl.style.opacity = '0';
                                        goalTooltipEl.remove();
                                        goalTooltipEl = null;
                                    }
                                });
                            }
                        } catch (err) {
                            console.error(`❌ [ERROR] Failed to render widget ${widgetKey}:`, err);
                            console.error(err.stack);

                            // Render a visible error box so the dashboard doesn't just look empty
                            if (widgetGrid) {
                                const errorBox = widgetGrid.createDiv({ cls: 'cpwn-pm-widget-error' });
                                errorBox.createDiv({ text: `Error rendering ${widgetKey}` });
                                errorBox.createDiv({ text: err.message, cls: 'error-details' });
                            }
                        }
                        break;
                    }

                    case 'swipeableMomentum': {
                        const widgetContainer = widgetGrid.createDiv({
                            cls: 'cpwn-pm-widget-container cpwn-pm-widget-large cpwn-swipeable-widget',
                            attr: { id: 'cpwn-swipeable-momentum-widget' }
                        });

                        // 2. Determine Settings
                        //const showTitle = typeof this.plugin.settings.showTaskWidgetTitles === 'boolean' ? this.plugin.settings.showTaskWidgetTitles : true;
                        //const showChevron = typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean' ? this.plugin.settings.showTaskWidgetChevrons : true;

                        const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, 'Goal momentum');

                        // 3. Check Collapsed State
                        if (!this.plugin.settings.collapsedWidgets) {
                            this.plugin.settings.collapsedWidgets = {};
                        }
                        const isCollapsed = this.plugin.settings.collapsedWidgets[widgetKey] || false;
                        if (isCollapsed) widgetContainer.addClass('collapsed');

                        // 4. Render Header
                        const header = widgetContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
                        const headerTitle = header.createDiv({ cls: 'cpwn-pm-widget-header-title' });

                        let toggleIcon = null;
                        if (showChevron) {
                            toggleIcon = headerTitle.createDiv({ cls: 'cpwn-widget-toggle-icon' });
                            // Set initial icon state based on isCollapsed
                            setIcon(toggleIcon, isCollapsed ? 'chevron-right' : 'chevron-down');
                        }

                        if (showTitle) {
                            //header.createEl('h3', { text: 'Goal momentum' });
                            header.createEl('h3', { text: title });
                        }

                        // 5. Render Content Wrapper
                        const contentWrapper = widgetContainer.createDiv({
                            cls: 'cpwn-widget-content'
                        });

                        // Apply initial visibility based on collapsed state
                        if (isCollapsed) {
                            contentWrapper.style.display = 'none';
                        }

                        // 6. Header Click Handler
                        header.addEventListener('click', async () => {
                            // 1. Toggle State
                            const currentlyCollapsed = widgetContainer.classList.toggle('collapsed');

                            // 2. Save Settings
                            this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
                            await this.plugin.saveSettings();

                            // 3. Update Icon
                            if (showChevron && toggleIcon) {
                                setIcon(toggleIcon, currentlyCollapsed ? 'chevron-right' : 'chevron-down');
                            }

                            // 4. Handle Content Visibility & Rendering
                            if (currentlyCollapsed) {
                                contentWrapper.style.display = 'none';
                            } else {
                                contentWrapper.style.display = 'block';

                                // CHECK: Is the chart empty? If so, we MUST render it now.
                                // This happens if it was collapsed by default on load.
                                if (!contentWrapper.hasChildNodes()) {
                                    // Fetch Data
                                    const chartDataObj = await GoalDataAggregator.getAllHistory(this.app, this.plugin.settings, this.allTasks);
                                    // Render
                                    const renderer = new CssChartRenderer(contentWrapper);
                                    renderer.renderSwipeableMomentum(chartDataObj);
                                } else {
                                    // If it already exists, just refresh/resize it in case it was hidden
                                    // (Optional: call chart.resize() if you had a direct reference, but re-rendering is safer for CssChartRenderer)
                                    const existingCanvas = contentWrapper.querySelector('canvas');
                                    if (existingCanvas && existingCanvas.chart) {
                                        existingCanvas.chart.resize();
                                        existingCanvas.chart.update();
                                    }
                                }
                            }
                        });


                        // Fetch Data & Initial Render (only if visible)
                        if (!isCollapsed) {
                            widgetContainer.dataset.widgetKey = 'swipeableMomentum';

                            const chartDataObj = await GoalDataAggregator.getAllHistory(this.app, this.plugin.settings, this.allTasks);
                            const renderer = new CssChartRenderer(contentWrapper);
                            renderer.renderSwipeableMomentum(chartDataObj);
                        }

                        break;
                    }

                    case 'taskstatusoverview': {
                        const metrics = await this.getTaskMetrics();
                        // This passes the entire metrics object as the second argument
                        this.renderTaskStatusWidget(
                            widgetGrid,
                            metrics,
                            'taskstatusoverview'
                        );
                        break;
                    }

                    case 'taskScorecard': {
                        const metrics = await this.getTaskMetrics();
                        this.renderTaskScorecardWidget(widgetGrid, metrics, 'taskScorecard');
                        break;
                    }

                    case 'opentaskprogressbar': {
                        const metrics = await this.getTaskMetrics();
                        this.renderOpenTaskProgressBarWidget(widgetGrid, metrics, 'opentaskprogressbar');
                        break;
                    }
                    case 'opentaskprogressbarsegments': {
                        const metrics = await this.getTaskMetrics();
                        this.renderOpenTaskProgressBarSegmentsWidget(widgetGrid, metrics, 'opentaskprogressbarsegments');
                        break;
                    }

                    case 'taskStatistics': {
                        this.renderTaskStatistics(widgetGrid, 'taskStatistics');
                        break;
                    }

                    default: {
                        if (customWidgetConfig) {
                            await this.renderCustomStatsWidget(widgetGrid, customWidgetConfig, this.allTasks);
                        }
                        break;
                    }
                }

                if (isInCollapsedSection) {
                    const lastWidget = widgetGrid.lastElementChild;
                    if (lastWidget) {
                        lastWidget.style.display = 'none';
                    }
                }

            } catch (error) {
                console.error(`❌ Error rendering widget '${widgetKey}':`, error);
                console.error('Stack trace:', error.stack);

                // Create an error placeholder so the dashboard doesn't break
                const errorContainer = widgetGrid.createDiv({
                    cls: 'cpwn-pm-widget-container cpwn-pm-widget-error'
                });
                errorContainer.createDiv({
                    cls: 'cpwn-widget-error-message',
                    text: `Failed to render "${widgetKey}". Check console for details.`
                });

                // Continue to next widget instead of crashing
                continue;
            }
        }
    }

    renderOpenTaskProgressBarSegmentsWidget(parentContainer, metrics, widgetKey, existingElement = null) {

        let container;
        if (existingElement) {
            container = existingElement;
            container.empty();
        } else {
            container = parentContainer.createDiv({
                cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium cpwn-progress-segmented-widget'
            });
        }
        container.id = `cpwn-widget-${widgetKey}`;

        const s = this.plugin.settings;

        // 1. Data Aggregation
        //const cancelled = metrics.cancelled || 0;
        const completed = metrics.completed || 0;
        const overdue = metrics.overdue || 0;
        const inProgress = metrics.inProgress || 0;
        const due = metrics.due || 0;
        const someday = metrics.someday || 0;

        const total = completed + overdue + inProgress + due + someday;
        const percent = total > 0 ? Math.round((completed / total) * 100) : 100;

        // 2. Main Bar Container
        const wrapper = container.createDiv({ cls: 'cpwn-progress-segmented-bar-wrapper' });
        const bar = wrapper.createDiv({ cls: 'cpwn-progress-segmented-bar' });

        // 3. Helper to create segments
        const addSegment = (count, color, label) => {
            if (count === 0) return;
            const segment = bar.createDiv({ cls: 'cpwn-progress-segmented-bar-segment' });
            segment.style.width = `${(count / total) * 100}%`;
            segment.style.backgroundColor = color;

            // NATIVE OBSIDIAN TOOLTIP (Safe)
            // Instead of addClass('tooltip'), use the native helper if available
            // or just the aria-label which Obsidian handles automatically in many themes.
            segment.setAttr('aria-label', `${label}: ${count}`);
        };

        // Render segments in visual order
        //addSegment(cancelled, s.taskStatusColorCancelled, 'Cancelled');
        addSegment(completed, s.taskStatusColorCompleted, 'Completed');
        addSegment(overdue, s.taskStatusColorOverdue, 'Overdue');
        addSegment(inProgress, s.taskStatusColorInProgress, 'In progress');
        addSegment(due, s.taskStatusColorOpen, 'Due');
        addSegment(someday, 'rgba(150, 150, 150, 0.3)', 'Someday');

        // 4. Centered Text Overlay
        const textOverlay = bar.createDiv({ cls: 'cpwn-progress-segmented-bar-text-overlay' });
        textOverlay.createSpan({ text: `${percent}% `, cls: 'cpwn-label-bold' });
        textOverlay.createSpan({ text: `(${total - completed} tasks remaining)`, cls: 'cpwn-label-dim' });

        return container;
    }



    renderOpenTaskProgressBarWidget(parentContainer, metrics, widgetKey, existingElement = null) {
        let container;
        if (existingElement) {
            container = existingElement;
            container.empty();
        } else {
            container = parentContainer.createDiv({
                cls: 'cpwn-pm-widget-container cpwn-pm-widget-medium cpwn-integrated-progress-widget'
            });
        }
        container.id = `cpwn-widget-${widgetKey}`;

        const s = this.plugin.settings;
        const totalOpen = (metrics.overdue || 0) + (metrics.due || 0) + (metrics.inProgress || 0) + (metrics.someday || 0);
        const completed = metrics.completed || 0;
        const totalWorkload = completed + totalOpen;
        const percent = totalWorkload > 0 ? Math.round((completed / totalWorkload) * 100) : 100;

        const wrapper = container.createDiv({ cls: 'cpwn-progress-integrated-wrapper' });

        // 1. The Bar Container
        const bar = wrapper.createDiv({ cls: 'cpwn-integrated-bar' });

        // 2. The Fill
        const fill = bar.createDiv({ cls: 'cpwn-integrated-fill' });
        fill.style.width = `${percent}%`;
        fill.style.backgroundColor = s.taskStatusColorCompleted;

        // 3. The Integrated Text (Absolute positioned over the bar)
        const textLabel = bar.createDiv({ cls: 'cpwn-integrated-text' });
        // textLabel.createSpan({ text: `Task Progress: `, cls: 'cpwn-label-dim' });
        textLabel.createSpan({ text: `${percent}% `, cls: 'cpwn-label-bold' });
        textLabel.createSpan({ text: `(${totalOpen} tasks remaining)`, cls: 'cpwn-label-dim' });

        return container;
    }


    // Renders the Task Scorecard widget with KPIs, breakdown, and progress bar.
    renderTaskScorecardWidget(parentContainer, metrics, widgetKey, existingElement = null) {

        let container;
        if (existingElement) {
            container = existingElement;
            container.empty();
        } else {
            container = parentContainer.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-large' });
        }
        container.id = `cpwn-widget-${widgetKey}`;

        /*let showTitle;
        if (typeof this.plugin.settings.overrideShowTitle === 'boolean') {
            showTitle = this.plugin.settings.overrideShowTitle;

        } else if (typeof this.plugin.settings.showTaskWidgetTitles === 'boolean') {
            showTitle = this.plugin.settings.showTaskWidgetTitles;

        } else {
            showTitle = true; // default fallback
        }

        let showChevron;
        if (typeof this.plugin.settings.overrideShowChevron === 'boolean') {
            showChevron = config.overrideShowChevron;

        } else if (typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean') {
            showChevron = this.plugin.settings.showTaskWidgetChevrons;
        } else {
            showChevron = true; // default fallback
        }
            */
        const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, 'Task scorecard');

        // --- State Management ---
        const isCollapsed = this.plugin.settings.collapsedWidgets[widgetKey] || false;
        if (isCollapsed) {
            container.addClass('cpwn-is-collapsed');
        }

        // --- UI Elements ---
        const header = container.createDiv({ cls: 'cpwn-pm-widget-header' });
        let toggleIcon = '';
        if (showChevron) {
            toggleIcon = header.createDiv({ cls: 'cpwn-heatmap-collapse-icon' });
        }
        if (showTitle) {
            header.createEl('h3', { text: title });
        }
        const scoreCardWrapper = container.createDiv({ cls: 'cpwn-widget-content-wrapper' });

        if (showTitle) {
            // --- Click Handler ---
            header.addEventListener('click', async () => {
                const currentlyCollapsed = container.classList.toggle('cpwn-is-collapsed');
                this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
                await this.plugin.saveSettings();
            });
        }

        const s = this.plugin.settings;

        // 1. KPI Cards Row
        const kpiRow = scoreCardWrapper.createDiv({ cls: 'cpwn-scorecard-kpi-row' });
        const renderKPI = (label, value, color, tooltip, tasks) => {
            const card = kpiRow.createDiv({ cls: 'cpwn-scorecard-kpi' });
            const valEl = card.createDiv({ text: value || 0, cls: 'cpwn-scorecard-kpi-value' });
            valEl.style.color = color;
            card.createDiv({ text: label, cls: 'cpwn-scorecard-kpi-label' });
            this.attachScorecardPopup(card, tasks, tooltip);
        };


        const lifetimeCount = metrics.completed || 0; // Use nullish coalescing for safety

        renderKPI('Open', metrics.open, s.taskStatusColorOpen, 'Open tasks across all statuses', metrics.openTasks);
        renderKPI('Completed', metrics.completedWithCreatedDate, s.taskStatusColorCompleted, 'Completed tasks with due & completion dates', metrics.completedWithCreatedDateTasks);
        renderKPI('Lifetime', lifetimeCount, 'var(--text-muted)', 'All completed tasks across entire history', metrics.allCompletedTasks);

        // 2. Active Breakdown (Includes Someday)
        const breakdown = scoreCardWrapper.createDiv({ cls: 'cpwn-scorecard-breakdown' });

        this.renderScoreCardRow(breakdown, 'Cancelled', metrics.cancelled, s.taskStatusColorCancelled, metrics.cancelledTasks);
        this.renderScoreCardRow(breakdown, 'Overdue', metrics.overdue, s.taskStatusColorOverdue, metrics.overdueTasks);
        this.renderScoreCardRow(breakdown, 'In progress', metrics.inProgress, s.taskStatusColorInProgress, metrics.inProgressTasks);
        this.renderScoreCardRow(breakdown, 'Due', metrics.due, s.taskStatusColorOpen, metrics.dueTasks);
        this.renderScoreCardRow(breakdown, 'Someday', metrics.someday, 'var(--text-faint)', metrics.somedayTasks);
        // 3. Progress Bar (Completion rate against Total Open workload)
        // Formula: Completed / (Completed + Total Open)
        const totalOpen = (metrics.overdue || 0) + (metrics.due || 0) + (metrics.inProgress || 0) + (metrics.someday || 0);
        const completed = metrics.completed || 0;
        const totalWorkload = completed + totalOpen;
        const percent = totalWorkload > 0 ? Math.round((completed / totalWorkload) * 100) : 100;

        const progressSection = scoreCardWrapper.createDiv({ cls: 'cpwn-scorecard-progress' });
        progressSection.createDiv({
            text: `Task completion progress: ${percent}% (${totalOpen} open tasks remaining)`,
            cls: 'cpwn-scorecard-progress-text'
        });
        const bar = progressSection.createDiv({ cls: 'cpwn-scorecard-bar' });
        const fill = bar.createDiv({ cls: 'cpwn-scorecard-fill' });
        fill.style.width = `${percent}%`;
        fill.style.backgroundColor = s.taskStatusColorCompleted;

        // --- Set Initial Icon ---
        if (showChevron) {
            setIcon(toggleIcon, 'chevron-down');
        }
        return container;
    }

    // Helper to render a single row in the scorecard breakdown.
    renderScoreCardRow(parentContainer, label, count, color, tasks) {
        if (!count || count === 0) return;

        const row = parentContainer.createDiv({ cls: 'cpwn-scorecard-item' });
        row.createSpan({ text: label, cls: 'cpwn-scorecard-item-label' });
        const pill = row.createSpan({ text: count, cls: 'cpwn-scorecard-item-pill' });
        pill.style.backgroundColor = color;
        this.attachScorecardPopup(row, tasks, label);
    }

    // --- Helper for Hover Popups ---
    attachScorecardPopup = (element, tasks, title,) => {
        if (!tasks || (Array.isArray(tasks) && tasks.length === 0)) return;

        const s = this.plugin.settings;

        element.addClass('is-interactive');

        element.addEventListener('mouseenter', (e) => {
            if (this.isPopupLocked) return;
            window.clearTimeout(this.hideTimeout);

            this.hoverTimeout = window.setTimeout(() => {
                // Formatting data for showFilePopup
                const dataByType = { tasks: Array.isArray(tasks) ? tasks : [tasks] };
                this.showFilePopup(element, dataByType, title, this.app.isMobile);
            }, s.otherNoteHoverDelay);
        });

        element.addEventListener('mouseleave', () => {
            window.clearTimeout(this.hoverTimeout);
            this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), s.popupHideDelay);
        });
    };

    // Renders the Task Status Overview widget with multiple horizontal bar charts.
    renderTaskStatusWidget(parentContainer, metrics, widgetKey, existingElement = null) {

        let statsContainer;
        if (existingElement) {
            statsContainer = existingElement;
            statsContainer.empty();
        } else {
            statsContainer = parentContainer.createDiv({ cls: 'cpwn-pm-widget-container cpwn-pm-widget-large' });
        }
        statsContainer.id = `cpwn-widget-${widgetKey}`;

        /*let showTitle;
        if (typeof this.plugin.settings.overrideShowTitle === 'boolean') {
            showTitle = this.plugin.settings.overrideShowTitle;

        } else if (typeof this.plugin.settings.showTaskWidgetTitles === 'boolean') {
            showTitle = this.plugin.settings.showTaskWidgetTitles;

        } else {
            showTitle = true; // default fallback
        }

        let showChevron;
        if (typeof this.plugin.settings.overrideShowChevron === 'boolean') {
            showChevron = config.overrideShowChevron;

        } else if (typeof this.plugin.settings.showTaskWidgetChevrons === 'boolean') {
            showChevron = this.plugin.settings.showTaskWidgetChevrons;
        } else {
            showChevron = true; // default fallback
        }*/

        const { title, showTitle, showChevron } = this.getWidgetDisplayConfig(widgetKey, 'Task status overview');

        // --- State Management ---
        const isCollapsed = this.plugin.settings.collapsedWidgets[widgetKey] || false;
        if (isCollapsed) {
            statsContainer.addClass('cpwn-is-collapsed');
        }

        // --- UI Elements ---
        const header = statsContainer.createDiv({ cls: 'cpwn-pm-widget-header' });
        let toggleIcon = '';
        if (showChevron) {
            toggleIcon = header.createDiv({ cls: 'cpwn-heatmap-collapse-icon' });
        }
        if (showTitle) {
            header.createEl('h3', { text: title });
        }
        const barChartsWrapper = statsContainer.createDiv({ cls: 'cpwn-widget-content-wrapper' });

        if (showTitle) {
            // --- Click Handler ---
            header.addEventListener('click', async () => {
                const currentlyCollapsed = statsContainer.classList.toggle('cpwn-is-collapsed');
                this.plugin.settings.collapsedWidgets[widgetKey] = currentlyCollapsed;
                await this.plugin.saveSettings();
            });
        }

        const total = metrics.total;

        // --- Bar Chart Rendering Logic ---
        const renderBars = () => {
            barChartsWrapper.empty();
            // Render each status bar. The order is adjusted to include the new "Due" metric.
            this.renderTaskBarChart(barChartsWrapper, 'Cancelled', metrics.cancelled, total, this.plugin.settings.taskStatusColorCancelled);
            this.renderTaskBarChart(barChartsWrapper, 'Overdue', metrics.overdue, total, this.plugin.settings.taskStatusColorOverdue);

            // 1. Add the new "Due" line
            this.renderTaskBarChart(barChartsWrapper, 'Due', metrics.due, total, this.plugin.settings.taskStatusColorOpen); // Reusing the "Open" color for "Due"

            this.renderTaskBarChart(barChartsWrapper, 'In progress', metrics.inProgress, total, this.plugin.settings.taskStatusColorInProgress);

            this.renderTaskBarChart(barChartsWrapper, 'Someday', metrics.someday, total, 'rgba(158, 158, 158, 0.6)');

            this.renderTaskBarChart(barChartsWrapper, 'Total open', metrics.open, total, this.plugin.settings.taskStatusColorOpen);

            // 2. Add the new primary "Completed" metric
            this.renderTaskBarChart(barChartsWrapper, 'Completed', metrics.completedWithCreatedDate, total, this.plugin.settings.taskStatusColorCompleted);

            // 3. Add the renamed original "Completed" metric
            this.renderTaskBarChart(barChartsWrapper, 'Total completed (inc tasks with no dates)', metrics.completed, total, this.plugin.settings.taskStatusColorCompleted);

        };

        renderBars();

        // --- Set Initial Icon ---
        if (showChevron) {
            setIcon(toggleIcon, 'chevron-down');
        }
    }


    /**
     * Renders a single horizontal bar chart for a task statistic.
     * This function creates the DOM elements directly without using Chart.js for better performance
     * and to match the requested style.
     *
     * @param {HTMLElement} parentContainer The container to append this chart to.
     * @param {string} label The text label for the metric (e.g., "Overdue").
     * @param {number} value The count for this metric.
     * @param {number} total The total number of items to calculate the percentage against.
     * @param {string} color The color of the bar.
     */
    renderTaskBarChart(parentContainer, label, value, total, color) {
        const percentage = total > 0 ? ((value / total) * 100).toFixed(0) : 0;
        const widgetEl = parentContainer.createDiv({ cls: 'cpwn-pm-bar-chart-widget' });

        // Determine what value to display based on the current mode
        const displayValue = this.taskBarChartMode === 'percent'
            ? `${percentage}%`
            : `${value}`;
        // Create the DOM elements
        widgetEl.createEl('div', { text: label, cls: 'cpwn-pm-bar-label' });
        widgetEl.createEl('div', { text: displayValue, cls: 'cpwn-pm-bar-display-value' });

        const barTrack = widgetEl.createDiv({ cls: 'cpwn-pm-bar-track' });
        const barFill = barTrack.createDiv({ cls: 'cpwn-pm-bar-fill' });

        barFill.style.width = `${percentage}%`;
        barFill.style.backgroundColor = color;
    }

    /**
     * Helper to re-render just the calendar grid.
     */
    renderCalendar() {
        if (this.calendarBodyEl) {
            this.calendarBodyEl.empty();
            this.generateMonthGrid(this.displayedMonth, this.calendarBodyEl);
        }
        this.updateAlertHeader();

    }

    async refreshData() {
        await this.buildAllTasksList();
        await this.collectAllFiles();
        this.renderCalendar();
        this.updateTabs();
    }

    /**
     * Shows a popup listing all notes, tasks, and assets associated with a specific day.
     * @param {HTMLElement} targetEl The calendar day element to position the popup near.
     * @param {object} dataByType An object containing arrays of items to display, keyed by type.
     * @param {Date} date The date for which the popup is being shown.
     */
    async showFilePopup(targetEl, dataByType, dateOrTitle, isMobile = false) {

        this.hideFilePopup();

        // --- Task Fetching Logic (Unchanged) ---
        if (dateOrTitle && typeof dateOrTitle !== 'string') {
            if (!dataByType.suppressTaskFetch) {
                const dateKey = moment(dateOrTitle).format('YYYY-MM-DD');
                const freshTasks = (this.allTasks || []).filter(task => {
                    if (!task.due?.moment) return false;
                    return task.due.moment.format('YYYY-MM-DD') === dateKey;
                });

                if (!dataByType.isCompletionHeatmap && dateOrTitle && typeof dateOrTitle !== 'string') {
                    const dateKey = moment(dateOrTitle).format('YYYY-MM-DD');
                    const freshTasks = (this.allTasks || []).filter(task => {
                        if (!task.due?.moment) return false;
                        return task.due.moment.format('YYYY-MM-DD') === dateKey;
                    });
                    dataByType.tasks = freshTasks;
                }
            }
        }

        this.activePopupArgs = { targetEl, dataByType, dateOrTitle, isMobile };
        this.popupEl = createDiv({ cls: 'cpwn-other-notes-popup' });

        // Inside showFilePopup method:

        this.popupEl.addEventListener('contextmenu', (event) => {
            const taskRow = event.target.closest('.cpwn-other-notes-popup-item');

            // Only proceed if it's a task row (has task path)
            if (!taskRow || (!taskRow.dataset.taskPath && !taskRow.getAttribute('data-task-path'))) return;

            event.preventDefault();
            event.stopPropagation();

            const menu = new Menu();

            // 1. Copy Direct Link (Block ID)
            menu.addItem((item) => {
                item.setTitle("Copy direct link to task")
                    .setIcon("link")
                    .onClick(async () => {
                        const filePath = taskRow.dataset.taskPath || taskRow.getAttribute('data-task-path');
                        const lineNumber = parseInt(taskRow.dataset.lineNumber || taskRow.getAttribute('data-line-number'), 10);

                        if (!filePath || isNaN(lineNumber)) return;

                        const file = this.app.vault.getAbstractFileByPath(filePath);
                        if (!file) return;

                        // A. GET CLEAN TITLE (From Memory or Regex)
                        let cleanTaskText = "Task";

                        // Try to find the task in your loaded cache first for accuracy
                        const memoryTask = (this.allTasks || []).find(t => t.path === filePath && t.lineNumber === lineNumber);

                        if (memoryTask) {
                            cleanTaskText = memoryTask.description;
                            // Strip metadata: Remove priority, recurrence, dates (everything after these emojis)
                            // Splits string at the first occurrence of any of these chars and takes the first part
                            cleanTaskText = cleanTaskText.split(/[⏰🔁📅✅🛫⏳🔺⏫🔽🔼]/)[0].trim();
                        }

                        // B. READ FILE & HANDLE BLOCK ID
                        let content = await this.app.vault.read(file);
                        let lines = content.split('\n');
                        let taskLine = lines[lineNumber];
                        if (!taskLine) return; // Safety check

                        // Fallback: If memory lookup failed, regex the raw line
                        if (!memoryTask) {
                            const match = taskLine.match(/^\s*[-\*+]\s+\[.?\]\s+(.*?)(?:\s[⏰🔁📅✅🛫⏳🔺⏫🔽🔼]|$)/);
                            cleanTaskText = match ? match[1].trim() : "Task";
                        }

                        // Truncate if still too long
                        if (cleanTaskText.length > 60) {
                            cleanTaskText = cleanTaskText.substring(0, 60) + "...";
                        }

                        // Check/Create Block ID
                        const blockIdMatch = taskLine.match(/\s\^([a-zA-Z0-9-]+)$/);
                        let blockId;

                        if (blockIdMatch) {
                            blockId = blockIdMatch[1];
                        } else {
                            blockId = Math.random().toString(36).substring(2, 8);
                            lines[lineNumber] = `${taskLine.trimEnd()} ^${blockId}`;
                            await this.app.vault.modify(file, lines.join('\n'));
                        }

                        // C. GENERATE LINK
                        const baseLink = this.app.metadataCache.fileToLinktext(file, file.path);
                        const noteTitle = file.basename;

                        // Format: [[Path#^ID | Clean Task Text - Note Title]]
                        const aliasedLink = `[[${baseLink}#^${blockId}|${cleanTaskText} - ${noteTitle}]]`;

                        await navigator.clipboard.writeText(aliasedLink);
                        new Notice(`Link copied: ${cleanTaskText}`);
                    });
            });

            menu.addItem((item) => {
                item.setTitle("Copy link to note")
                    .setIcon("copy")
                    .onClick(async () => {
                        const filePath = taskRow.dataset.taskPath || taskRow.getAttribute('data-task-path');
                        if (!filePath) return;

                        const file = this.app.vault.getAbstractFileByPath(filePath);
                        if (file) {
                            const link = this.app.metadataCache.fileToLinktext(file, file.path);
                            await navigator.clipboard.writeText(`[[${link}]]`);
                            new Notice("Note link copied!");
                        }
                    });
            });

            menu.showAtMouseEvent(event);
        });

        const { settings } = this.plugin;

        if (isMobile) {
            this.popupEl.addClass('cpwn-is-mobile-popup');
        }

        this.popupFileChangeListener = (file) => {
            const relevantPaths = new Set([
                ...(dataByType.daily || []).map(f => f.path),
                ...(dataByType.created || []).map(f => f.path),
                ...(dataByType.modified || []).map(f => f.path),
                ...(dataByType.assets || []).map(f => f.path),
                ...(dataByType.tasks || []).map(t => t.path)
            ]);
            if (relevantPaths.has(file.path)) {
                this.refreshPopupContent(dateOrTitle);
            }
        };

        const headerRow = this.popupEl.createDiv({ cls: 'cpwn-popup-header' });
        let headerText;
        if (typeof dateOrTitle === 'string') {
            headerText = dateOrTitle;
        } else {
            headerText = moment(dateOrTitle).format("dddd, D MMMM YYYY");
        }
        headerRow.createDiv({ cls: 'cpwn-popup-header-title', text: headerText });

        const closeBtn = headerRow.createDiv({ cls: 'cpwn-popup-close-btn' });
        setIcon(closeBtn, 'x');
        headerRow.addEventListener('click', () => this.hideFilePopup());

        const contentWrapper = this.popupEl.createDiv({ cls: 'cpwn-popup-content-wrapper' });

        if (dataByType.ics && dataByType.ics.length > 0) {
            contentWrapper.createEl('h6', { text: "Calendar events", cls: "cpwn-popup-section-header" });
            dataByType.ics.forEach(event => {
                const itemEl = contentWrapper.createDiv({ cls: "cpwn-other-notes-popup-item cpwn-is-calendar-event" });
                const iconEl = itemEl.createDiv({ cls: 'note-icon' });
                setIcon(iconEl, 'calendar');
                const titleWrapper = itemEl.createDiv({ cls: 'cpwn-note-title-wrapper' });
                titleWrapper.createDiv({ cls: 'cpwn-note-title' }).setText(event.summary);
                if (!event.isAllDay && event.startTime && event.endTime) {
                    const timeString = `${event.startTime} - ${event.endTime}`;
                    titleWrapper.createDiv({ text: timeString, cls: 'cpwn-note-path' });
                }
            });
            const hasOtherContent = (dataByType.tasks && dataByType.tasks.length > 0) || (dataByType.daily && dataByType.daily.length > 0);
            if (hasOtherContent) {
                contentWrapper.createDiv({ cls: "cpwn-popup-separator" });
            }
        }

        // --- UPDATED ITEM RENDERER ---
        const addFileToList = (container, file, type) => {
            const itemEl = container.createDiv({ cls: 'cpwn-other-notes-popup-item cpwn-note-highlight-note-row' });

            itemEl.dataset.filePath = file.path;

            // Apply the note highlight color if applicable
            this.applyPinnedNoteColorToRow(file.path, itemEl);

            // 1. ALWAYS CREATE THE STATUS DOT
            const dot = itemEl.createDiv({ cls: 'cpwn-popup-file-dot' });
            if (type === 'daily') {
                dot.style.backgroundColor = settings.dailyNoteDotColor;
            } else if (type === 'created') {
                dot.style.backgroundColor = settings.noteCreatedColor;
            } else if (type === 'modified') {
                dot.style.backgroundColor = settings.noteModifiedColor;
            } else if (type === 'asset') {
                dot.style.backgroundColor = settings.assetDotColor;
            }

            // 2. IF ASSET, ADD ICON OR THUMBNAIL
            if (type === 'asset') {
                const iconWrapper = itemEl.createDiv({ cls: 'cpwn-popup-file-icon' });

                // --- ALIGNMENT FIX ---
                iconWrapper.style.display = 'inline-flex'; // Sit inline with text/dot
                iconWrapper.style.alignItems = 'start';
                iconWrapper.style.justifyContent = 'center';

                // Fixed dimensions
                iconWrapper.style.width = '24px';
                iconWrapper.style.height = '24px';

                // Margins relative to dot and text
                iconWrapper.style.marginLeft = '8px';  // Push away from red dot
                iconWrapper.style.marginRight = '8px'; // Push away from text title

                // Prevent shrinking
                iconWrapper.style.flexShrink = '0';

                if (this.isImageAsset(file)) {
                    const thumbnail = iconWrapper.createEl('img', { cls: 'cpwn-popup-asset-thumbnail' });
                    thumbnail.src = this.app.vault.getResourcePath(file);

                    // Force image to fill the 24x24 box exactly
                    thumbnail.style.width = '100%';
                    thumbnail.style.height = '100%';
                    thumbnail.style.objectFit = 'cover';
                    thumbnail.style.borderRadius = '3px';
                    thumbnail.style.display = 'block'; // Remove inline image gap
                    thumbnail.style.margin = '0';
                } else {
                    const { icon, color } = this.getFileIconInfo(file.extension);
                    setIcon(iconWrapper, icon);
                    iconWrapper.style.color = color;

                    const svg = iconWrapper.querySelector('svg');
                    if (svg) {
                        svg.style.width = '18px'; // 18px fits well in 24px box
                        svg.style.height = '18px';
                        svg.style.display = 'block';
                    }
                }
            }

            // 3. TITLE & PATH
            const titlePathWrapper = itemEl.createDiv({ cls: 'cpwn-note-title-path-wrapper' });
            const displayName = file.path.toLowerCase().endsWith('.md') ? file.basename : file.name;
            titlePathWrapper.createDiv({ text: displayName, cls: 'cpwn-note-title' });
            if (file.parent && file.parent.path !== '/') {
                titlePathWrapper.createDiv({ text: file.parent.path, cls: 'cpwn-note-path' });
            }

            itemEl.addEventListener('click', (e) => {
                e.stopPropagation();
                e.stopImmediatePropagation();
                this.handleFileClick(file, e, {});
                this.hideFilePopup();
            });
        };

        const addTaskToList = async (container, task, view) => {
            const itemEl = container.createDiv({ cls: 'cpwn-other-notes-popup-item' });
            itemEl.style.display = 'block';
            itemEl.style.padding = '0';
            itemEl.style.border = 'none';

            itemEl.dataset.taskStatus = task.status.type;
            itemEl.dataset.taskSource = task.source || 'obsidian-tasks';
            itemEl.dataset.taskPath = task.path || '';
            itemEl.dataset.lineNumber = task.lineNumber == null ? '' : String(task.lineNumber);
            itemEl.dataset.todoistId = task.todoistId || '';

            const layoutId = view.plugin.settings.taskLayout || 'default';
            const customConfig = view.plugin.settings.customLayoutConfig;

            view.layoutRenderer.render(itemEl, task, layoutId, customConfig);

            itemEl.addEventListener('click', (e) => {
                if (e.target.closest('.cpwn-task-checkbox') ||
                    e.target.closest('.cpwn-task-tag-pill')) {
                    return;
                }
                e.stopPropagation();
                if (task.source === 'todoist') {
                    window.open(`todoist://task?id=${task.todoistId || task.id}`);
                } else {
                    const file = view.app.vault.getAbstractFileByPath(task.path);
                    if (file) {
                        view.handleFileClick(file, e, { line: task.lineNumber });
                    }
                }
                view.hideFilePopup();
            });
        };

        const allFiles = [...(dataByType.daily || []), ...(dataByType.created || []), ...(dataByType.modified || []), ...(dataByType.assets || [])];
        const hasTasks = dataByType.tasks && dataByType.tasks.length > 0;
        const hasFiles = allFiles.length > 0;

        if (hasTasks) {
            contentWrapper.createEl('h6', { text: 'Tasks', cls: 'cpwn-popup-section-header' });
            this.sortTasks(dataByType.tasks);
            for (const task of dataByType.tasks) {
                await addTaskToList(contentWrapper, task, this);
            }
        }
        if (hasTasks && hasFiles) {
            contentWrapper.createDiv({ cls: 'cpwn-popup-separator' });
        }
        if (hasFiles) {
            contentWrapper.createEl('h6', { text: 'Notes & assets', cls: 'cpwn-popup-section-header' });

            const renderedFilePaths = new Set();

            const addUniqueFile = (file, type) => {
                if (file && file.path && !renderedFilePaths.has(file.path)) {
                    addFileToList(contentWrapper, file, type);
                    renderedFilePaths.add(file.path);
                }
            };

            (dataByType.daily || []).forEach(file => addUniqueFile(file, 'daily'));
            (dataByType.created || []).forEach(file => addUniqueFile(file, 'created'));
            (dataByType.modified || []).forEach(file => addUniqueFile(file, 'modified'));
            (dataByType.assets || []).forEach(file => addUniqueFile(file, 'asset'));
        }

        if (!contentWrapper.hasChildNodes()) {
            this.hideFilePopup();
            return;
        }

        this.popupEl.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimeout));
        this.popupEl.addEventListener('mouseleave', () => {
            this.hideTimeout = window.setTimeout(() => this.hideFilePopup(), this.plugin.settings.popupHideDelay);
        });

        document.body.appendChild(this.popupEl);

        this.popupEl.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        if (isMobile && window.innerWidth < 768) {
            this.popupEl.style.top = '50%';
            this.popupEl.style.left = '50%';
            this.popupEl.style.transform = 'translate(-50%, -50%)';
            this.popupEl.style.visibility = 'visible';
            return;
        } else {
            const popupRect = this.popupEl.getBoundingClientRect();
            const targetRect = targetEl.getBoundingClientRect();
            const viewportWidth = window.innerWidth;
            const viewportHeight = window.innerHeight;
            const margin = this.plugin.settings.popupGap;
            let finalTop = targetRect.bottom + margin;
            if (finalTop + popupRect.height > viewportHeight) finalTop = targetRect.top - popupRect.height - margin;
            if (finalTop < margin) finalTop = margin;
            let finalLeft = targetRect.left;
            if (finalLeft + popupRect.width > viewportWidth - margin) finalLeft = targetRect.right - popupRect.width;
            if (finalLeft < margin) finalLeft = margin;
            this.popupEl.style.top = `${finalTop}px`;
            this.popupEl.style.left = `${finalLeft}px`;
            this.popupEl.style.visibility = 'visible';
        }
    }


    /**
     * Hides and destroys the file popup element.
     */
    hideFilePopup() {
        window.clearTimeout(this.hoverTimeout);
        window.clearTimeout(this.hideTimeout);

        this.activePopupArgs = null;

        if (this.popupEl) {
            this.popupEl.remove();
            this.popupEl = null;
            this.activeHoverCell = null;

            this.taskCache = new Map();
        }
    }

    // Updates the month title element with the currently displayed month.
    updateMonthTitle() {
        this.populateStyledTitle(this.monthNameEl, this.displayedMonth);
    }

    // Changes the displayed month by a given offset or resets to the current month.
    changeMonth(offset, toToday = false) {
        if (toToday) {
            this.displayedMonth = new Date();
        } else {
            this.displayedMonth.setMonth(this.displayedMonth.getMonth() + offset, 1);
        }

        this.updateMonthTitle();
        this.renderCalendar();
        this.updateTodayBtnAriaLabel();

        this.updateDayHeaderHighlight();
    }

    // Updates the label of the "Today" button based on the current state.
    updateTodayBtnAriaLabel() {
        const now = new Date();
        const isCurrentMonth = moment(this.displayedMonth).isSame(now, 'month');
        let label;

        if (isCurrentMonth) {
            label = this.isPopupLocked ? 'Popups disabled. Click to re-enable.' : 'Popups enabled. Click to disable.';
        } else {
            label = 'Go to current month';
        }
        this.todayBtn.setAttribute('aria-label', label);
    }

    // Checks if an element is fully within the viewport.
    isElementInViewport(el) {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return (
            rect.top >= 0 &&
            rect.left >= 0 &&
            rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
            rect.right <= (window.innerWidth || document.documentElement.clientWidth)
        );
    }

    /**
     * Adds keyboard event listeners to a row element for list navigation.
     * @param {HTMLElement} row The row element (e.g., a `.cpwn-note-row` or `.cpwn-task-row`).
     * @param {HTMLInputElement} searchInputEl The search input associated with the list.
     */
    addKeydownListeners(row, searchInputEl) {
        row.setAttribute('tabindex', -1); // Make the row focusable.
        row.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                row.click();
                return;
            }

            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const container = row.closest('.cpwn-notes-container, .cpwn-tasks-container');
            if (!container) return;

            const items = Array.from(container.querySelectorAll('.cpwn-note-row, .cpwn-task-row'));
            const currentIndex = items.indexOf(row);

            let nextIndex = e.key === 'ArrowDown' ? currentIndex + 1 : currentIndex - 1;

            if (nextIndex >= 0 && nextIndex < items.length) {
                items[nextIndex].focus();
            } else if (e.key === 'ArrowUp' && searchInputEl) {
                // If at the top of the list, focus the search input.
                searchInputEl.focus();
            }
        });
    }

    getCurrentlyVisibleNotes() {
        const settings = this.plugin.settings;

        if (this.notesViewMode === 'pinned') {
            const pinValue = settings.pinTag.toLowerCase();
            // Use your actual pinning logic here:
            return this.app.vault.getMarkdownFiles().filter(file => {
                const cache = this.app.metadataCache.getFileCache(file);
                if (!cache) return false;
                if (cache.tags?.some(tag => tag.tag.toLowerCase().includes(pinValue))) return true;
                const frontmatter = cache.frontmatter;
                if (frontmatter) {
                    for (const key in frontmatter) {
                        const value = frontmatter[key];
                        if (typeof value === 'string' && value.toLowerCase().includes(pinValue)) return true;
                        if (Array.isArray(value) && value.some(item => typeof item === 'string' && item.toLowerCase().includes(pinValue))) return true;
                    }
                }
                return false;
            });
        } else {
            // Recent notes logic
            const cutoff = moment().subtract(settings.notesLookbackDays, 'days').valueOf();
            return this.app.vault.getMarkdownFiles()
                .filter(file => !settings.ignoreFolders.some(f => file.path.startsWith(f)) &&
                    (file.stat.mtime >= cutoff || file.stat.ctime >= cutoff));
        }
    }


    /**
     * Populates the "Notes" tab with either recent or pinned notes.
     */
    async populateNotes() {
        if (!this.notesContentEl) return;
        this.notesContentEl.empty();

        const settings = this.plugin.settings;
        //let notesToShow = [];
        let notesToShow = this.getCurrentlyVisibleNotes();

        // --- 1. FILTER AND SORT NOTES ---
        if (this.notesViewMode === 'pinned') {
            if (this.pinnedSortOrder === 'z-a') {
                notesToShow.sort((a, b) => b.basename.localeCompare(a.basename));
            } else if (this.pinnedSortOrder === 'custom') {
                const customOrder = settings.pinnedNotesCustomOrder;
                notesToShow.sort((a, b) => {
                    const indexA = customOrder.indexOf(a.path);
                    const indexB = customOrder.indexOf(b.path);

                    if (indexA !== -1 && indexB !== -1) {
                        return indexA - indexB;
                    }
                    if (indexA !== -1) {
                        return -1;
                    }
                    if (indexB !== -1) {
                        return 1;
                    }
                    return a.basename.localeCompare(b.basename);
                });
            } else { // a-z
                notesToShow.sort((a, b) => a.basename.localeCompare(b.basename));
            }
        } else { // recent notes mode
            // When not in pinned mode, ensure reorder mode is always off
            this.isReorderModeActive = false;
            const cutoff = moment().subtract(settings.notesLookbackDays, 'days').valueOf();
            notesToShow = this.app.vault.getMarkdownFiles()
                .filter(file => !settings.ignoreFolders.some(f => file.path.startsWith(f)) && (file.stat.mtime >= cutoff || file.stat.ctime >= cutoff))
                .sort((a, b) => b.stat.mtime - a.stat.mtime);
        }

        // --- 2. APPLY SEARCH TERM ---
        // --- Filtering Logic ---
        const searchTerm = this.notesSearchTerm.toLowerCase();
        const colorMap = this.plugin.settings.pinnedNoteColorsByPath || {}; // Get the color map

        let filteredNotes;

        if (searchTerm.startsWith('#')) {
            const tagToFilter = searchTerm.toLowerCase();
            const tagWithoutHash = tagToFilter.substring(1);

            filteredNotes = notesToShow.filter(file => {
                const cache = this.app.metadataCache.getFileCache(file);
                if (!cache) return false;

                // 1. Check inline tags
                if (cache.tags && cache.tags.some(t => t.tag.toLowerCase() === tagToFilter)) {
                    return true;
                }

                // 2. Check frontmatter 'tags' property
                if (cache.frontmatter && cache.frontmatter.tags) {
                    const fmTags = Array.isArray(cache.frontmatter.tags) ? cache.frontmatter.tags : [cache.frontmatter.tags];
                    if (fmTags.some(tag => typeof tag === 'string' && tag.toLowerCase() === tagWithoutHash)) {
                        return true;
                    }
                }

                // 3. Check frontmatter 'tag' property (singular)
                if (cache.frontmatter && typeof cache.frontmatter.tag === 'string' && cache.frontmatter.tag.toLowerCase() === tagWithoutHash) {
                    return true;
                }

                return false;
            });
        } else if (searchTerm.startsWith('c:')) {
            const targetColorId = searchTerm.replace('c:', '').trim();
            filteredNotes = notesToShow.filter(file => {
                const noteColor = colorMap[file.path];
                // Checks if the note's stored color ID (e.g., "red-highlight") matches the filter
                return noteColor && noteColor.includes(targetColorId);
            });
        } else if (searchTerm === 'status:unlinked') {
            // This is a placeholder for the unlinked notes logic you might add
            // For now, it will show all notes. Replace with actual logic.
            filteredNotes = notesToShow;
        } else if (searchTerm) {
            //filteredNotes = notesToShow.filter(file => file.basename.toLowerCase().includes(searchTerm));
            const parsedGroups = this.parseSearchQuery(searchTerm.toLowerCase());
            filteredNotes = notesToShow.filter(file =>
                this.searchMatchesNote(file, parsedGroups)
            );

        } else {
            filteredNotes = notesToShow;
        }

        // --- 3. RENDER THE VIEW ---
        if (this.notesViewMode === 'pinned') {
            const groupContainer = this.notesContentEl.createDiv({ cls: 'cpwn-note-group-container' });
            // Apply the reorder mode class if it's active
            if (this.isReorderModeActive) {
                groupContainer.addClass('cpwn-reorder-mode-active');
            }

            const header = groupContainer.createDiv({ cls: 'cpwn-note-group-header' });
            const headerContent = header.createDiv({ cls: 'cpwn-note-group-header-content', attr: { 'aria-live': 'polite' } });
            setIcon(headerContent, settings.tabIcons.pinned || 'pin');
            headerContent.createSpan({ text: 'Pinned notes' });

            const sortIndicator = headerContent.createSpan({ cls: 'cpwn-pinned-sort-indicator' });
            const updateSortVisuals = () => {
                if (this.pinnedSortOrder === 'z-a') {
                    sortIndicator.setText('Z-A');
                    headerContent.setAttribute('aria-label', 'Current sort: Z-A. Click for Custom sort.');
                } else if (this.pinnedSortOrder === 'custom') {
                    sortIndicator.setText('Custom');
                    headerContent.setAttribute('aria-label', 'Current sort: Custom. Click for A-Z sort.');
                } else { // a-z
                    sortIndicator.setText('A-Z');
                    headerContent.setAttribute('aria-label', 'Current sort: A-Z. Click for Z-A sort.');
                }
            };
            updateSortVisuals();

            let longPressTriggered = false;

            // A standard click cycles through sort orders and disables reorder mode.
            headerContent.addEventListener('click', () => {

                if (longPressTriggered) {
                    longPressTriggered = false;
                    return;
                }

                this.isReorderModeActive = false; // Always disable reorder mode on click
                if (this.pinnedSortOrder === 'a-z') this.pinnedSortOrder = 'z-a';
                else if (this.pinnedSortOrder === 'z-a') this.pinnedSortOrder = 'custom';
                else this.pinnedSortOrder = 'a-z';
                this.populateNotes();
            });

            // A long-press on mobile (in custom sort) toggles reorder mode.
            if (Platform.isMobile) {
                let touchTimer = null;
                headerContent.addEventListener('touchstart', (e) => {
                    if (this.pinnedSortOrder !== 'custom') return;
                    e.preventDefault();
                    longPressTriggered = false;
                    touchTimer = window.setTimeout(() => {
                        touchTimer = null;
                        longPressTriggered = true;

                        this.isReorderModeActive = !this.isReorderModeActive;
                        if (navigator.vibrate) navigator.vibrate(50);
                        this.populateNotes(); // Re-render to show/hide handles
                    }, 700);
                });
                const cancelTimer = () => window.clearTimeout(touchTimer);
                headerContent.addEventListener('touchend', cancelTimer);
                headerContent.addEventListener('touchmove', cancelTimer);
            }

            header.createDiv({ cls: 'cpwn-note-group-count', text: filteredNotes.length.toString() });

            const listWrapper = groupContainer.createDiv({ cls: 'cpwn-note-list-wrapper' });

            if (filteredNotes.length === 0) {
                const emptyMessageEl = listWrapper.createDiv({ cls: 'cpwn-pinned-notes-empty-message' });
                const pinTag = this.plugin.settings.pinTag || 'pin'; // Safely get the tag
                emptyMessageEl.appendText("No pinned notes. To pin a note, add the ");
                emptyMessageEl.createEl("code", { text: `#${pinTag}` });
                emptyMessageEl.appendText(" tag to its properties or body.");
            } else {
                listWrapper.addEventListener('drop', async (e) => {
                    e.preventDefault();
                    await this.savePinnedOrder(listWrapper);
                });

                filteredNotes.forEach(file => this.renderNoteItem(file, listWrapper));
            }

        } else { // recent notes mode
            const groups = {
                today: [],
                yesterday: [],
                thisWeek: [],
                lastWeek: [],
            };
            const groupOrder = [
                { key: 'today', label: 'Today' },
                { key: 'yesterday', label: 'Yesterday' },
                { key: 'thisWeek', label: 'This week' },
                { key: 'lastWeek', label: 'Last week' },
            ];
            const now = moment();
            const startOfThisWeek = now.clone().startOf('week');
            const startOfLastWeek = now.clone().subtract(1, 'week').startOf('week');

            for (let i = 0; i < 12; i++) {
                const month = now.clone().subtract(i, 'months');
                const monthKey = month.format('YYYY-MM');
                if (!groups[monthKey]) {
                    groups[monthKey] = [];
                    groupOrder.push({ key: monthKey, label: month.format('MMMM YYYY') });
                }
            }
            groups['older'] = [];
            groupOrder.push({ key: 'older', label: 'Older' });

            // --- 2. NOTE SORTING LOGIC ---
            filteredNotes.forEach(file => {
                const modTime = moment(file.stat.mtime);
                if (modTime.isSame(now, 'day')) {
                    groups.today.push(file);
                } else if (modTime.isSame(now.clone().subtract(1, 'day'), 'day')) {
                    groups.yesterday.push(file);
                } else if (modTime.isAfter(startOfThisWeek)) {
                    groups.thisWeek.push(file);
                } else if (modTime.isAfter(startOfLastWeek)) {
                    groups.lastWeek.push(file);
                } else {
                    const monthKey = modTime.format('YYYY-MM');
                    if (groups[monthKey]) {
                        groups[monthKey].push(file);
                    } else {
                        groups.older.push(file);
                    }
                }
            });

            // --- 3. RENDERING WITH DEFAULT COLLAPSE LOGIC ---
            groupOrder.forEach(groupInfo => {
                const notesInGroup = groups[groupInfo.key];
                if (notesInGroup.length > 0) {
                    const groupContainer = this.notesContentEl.createDiv({ cls: 'cpwn-note-group-container' });

                    // Apply the default collapsed state for monthly groups
                    const isMonthlyGroup = /^\d{4}-\d{2}$/.test(groupInfo.key);
                    let isCollapsed;

                    if (isMonthlyGroup) {
                        isCollapsed = this.collapsedNoteGroups[groupInfo.key] !== false;
                    } else {
                        isCollapsed = this.collapsedNoteGroups[groupInfo.key] === true;
                    }

                    if (isCollapsed) {
                        groupContainer.addClass('cpwn-is-collapsed');
                    }

                    const header = groupContainer.createDiv({ cls: 'cpwn-note-group-header' });
                    const headerContent = header.createDiv({ cls: 'cpwn-note-group-header-content' });
                    const collapseIcon = headerContent.createDiv({ cls: 'cpwn-note-group-collapse-icon' });
                    setIcon(collapseIcon, 'chevron-down');
                    headerContent.createSpan({ text: groupInfo.label });
                    header.createDiv({ cls: 'cpwn-note-group-count', text: notesInGroup.length.toString() });

                    header.addEventListener('click', () => {
                        const currentlyCollapsed = groupContainer.classList.toggle('cpwn-is-collapsed');
                        this.collapsedNoteGroups[groupInfo.key] = currentlyCollapsed;
                        this.plugin.saveSettings();
                    });

                    const listWrapper = groupContainer.createDiv({ cls: 'cpwn-note-list-wrapper' });
                    notesInGroup.forEach(file => this.renderNoteItem(file, listWrapper));
                }
            });
        }
    }

    // Populates the "Tasks" tab with filtered, sorted, and grouped tasks.
    async populateTasks() {
        if (!this.tasksContentEl) return;

        await this.buildAllTasksList();

        this.reconcileCurrentTaskGroups();
    }

    reconcileCurrentTaskGroups() {
        if (!this.tasksContentEl) return;

        const settings = this.plugin.settings;
        const searchTerm = (this.tasksSearchTerm || '').toLowerCase();

        let filteredTasks = this.allTasks;

        if (this.plugin.settings.showCompletedTasksToday) {
            filteredTasks = this.allTasks.filter(task => {
                const isCompleted = task.status?.type === 'DONE';

                if (!isCompleted) {
                    // Always show incomplete tasks
                    return true;
                }

                // For completed tasks, only show if completed today
                const completionDate = task.done?.moment;
                if (completionDate) {
                    //console.log('Completion Date:', completionDate.format());
                    return completionDate.isSame(moment(), 'day');
                }

                // If no completion date, don't show completed tasks
                return false;
            });
        }

        if (searchTerm) {

            const searchTerm = this.tasksSearchTerm.toLowerCase();
            const parsedGroups = this.parseSearchQuery(searchTerm);
            filteredTasks = this.allTasks.filter(task =>
                searchTerm === "" ? true : this.searchMatches(task.description.toLowerCase(), parsedGroups)
            );

        } else {

            if (settings.hideCompletedTasks) {
                filteredTasks = filteredTasks.filter(t => t.status.type !== 'DONE');
            }
        }

        this.sortTasks(filteredTasks);

        const newGroupData = settings.taskGroupBy === 'tag'
            ? this.groupTasksByTag(filteredTasks)
            : this.groupTasksByDate(filteredTasks);

        this.reconcileTaskGroups(newGroupData);
        this.updateAlertHeader();
    }

    /**
     * Sorts a list of tasks based on Alerts, Priority, and User Settings.
     * @param {Array} tasks - The array of task objects to sort.
     * @returns {Array} - The sorted array.
     */
    sortTasks(tasks) {
        const settings = this.plugin.settings;

        return tasks.sort((a, b) => {
            // --- Parse Data ---
            const aParsed = this.parseAndStripAlerts(a.description, a.dueDate);
            const bParsed = this.parseAndStripAlerts(b.description, b.dueDate);
            const aAlert = aParsed.alert ? moment(`${aParsed.alert.date} ${aParsed.alert.time}`, "YYYY-MM-DD HH:mm") : null;
            const bAlert = bParsed.alert ? moment(`${bParsed.alert.date} ${bParsed.alert.time}`, "YYYY-MM-DD HH:mm") : null;
            const aHasAlert = aAlert && aAlert.isValid();
            const bHasAlert = bAlert && bAlert.isValid();

            const pA = a.priority ?? 2;
            const pB = b.priority ?? 2;
            const dueA = this.getTaskDueMoment(a);
            const dueB = this.getTaskDueMoment(b);

            // --- 1. PRIORITY MODE (Hierarchy: Priority -> Time) ---
            if (settings.taskSortOrder === 'priority') {
                // Primary Check: Priority (Lower number = Higher priority)
                if (pA !== pB) return pA - pB;

                // Secondary Check: Time (Alerts vs Due Date)
                // Treat Alert as a specific time, Due Date as End-of-Day
                const effA = aHasAlert ? aAlert : (dueA ? dueA.clone().endOf('day') : null);
                const effB = bHasAlert ? bAlert : (dueB ? dueB.clone().endOf('day') : null);

                if (!effA && effB) return 1;  // Task with time comes before task with NO time
                if (effA && !effB) return -1;
                if (effA && effB && !effA.isSame(effB)) return effA.isBefore(effB) ? -1 : 1;

                return a.description.localeCompare(b.description);
            }

            // --- 2. DUE DATE MODE (Hierarchy: Time -> Priority) ---
            if (settings.taskSortOrder === 'dueDate') {
                // Compare Effective Times (Alerts float to top because they are earlier in the day than End-of-Day due dates)
                const effA = aHasAlert ? aAlert : (dueA ? dueA.clone().endOf('day') : null);
                const effB = bHasAlert ? bAlert : (dueB ? dueB.clone().endOf('day') : null);

                // 1. Tasks with ANY time/date come before tasks with NONE
                if (!effA && effB) return 1;
                if (effA && !effB) return -1;

                // 2. Chronological Sort
                if (effA && effB && !effA.isSame(effB)) return effA.isBefore(effB) ? -1 : 1;

                // 3. Tie-breaker: Priority
                if (pA !== pB) return pA - pB;

                return a.description.localeCompare(b.description);
            }

            // --- 3. OTHER SORTS (A-Z, Z-A) ---
            // Fallback to alphabetical, but keeping alerts grouped is usually nice. 
            // If you prefer strict A-Z, remove the alert check here.
            if (aHasAlert && !bHasAlert) return -1;
            if (!aHasAlert && bHasAlert) return 1;

            if (settings.taskSortOrder === 'z-a') return b.description.localeCompare(a.description);
            return a.description.localeCompare(b.description);
        });
    }



    // Renders the checkbox symbol for a task using MarkdownRenderer.
    async renderTaskSymbol(checkboxEl, task) {
        checkboxEl.empty();
        checkboxEl.className = 'cpwn-task-checkbox-symbol';

        const status = task.status;

        // Create a minimal markdown string with the task
        const markdownText = `- [${task.status.symbol}] `;
        //`- [${status}] `;

        // Use MarkdownRenderer to render it - this will inherit ALL theme styling
        await MarkdownRenderer.render(
            this.app,
            markdownText,
            checkboxEl,
            task.path,
            this
        );
    }

    // Generates a unique, stable key for a task item for DOM reconciliation.
    getTaskKey(task) {
        if (task.cpwnId) return task.cpwnId;
        if (task.source === 'todoist') return `todoist:${task.todoistId || task.id}`;
        return `${task.path}#${task.lineNumber}`;
    }

    getTaskDueMoment(task) {
        const candidates = [
            task?.due?.moment,
            task?.dueDate,
            task?.due
        ];

        for (const candidate of candidates) {
            if (!candidate) continue;

            if (moment.isMoment(candidate)) {
                if (candidate.isValid()) return candidate.clone();
                continue;
            }

            if (candidate?.moment && moment.isMoment(candidate.moment)) {
                if (candidate.moment.isValid()) return candidate.moment.clone();
                continue;
            }

            const parsed = moment(candidate, ['YYYY-MM-DD', moment.ISO_8601], true);
            if (parsed.isValid()) return parsed;

            const fallback = moment(new Date(candidate));
            if (fallback.isValid()) return fallback;
        }

        return null;
    }

    // Groups tasks by their due date, adding the necessary metadata for rendering.
    groupTasksByDate(tasks) {
        const settings = this.plugin.settings;
        const now = moment().startOf('day');

        const groupsData = { overdue: [], today: [], tomorrow: [], next7days: [], future: [], noDate: [], completed: [] };
        tasks.forEach(task => {

            // console.log(task.status?.type);
            if (task.status?.type === 'DONE') {
                groupsData.completed.push(task);
                return;
            }

            const dueMoment = this.getTaskDueMoment(task);
            if (!dueMoment) {
                groupsData.noDate.push(task);
                return;
            }
            const due = dueMoment.startOf('day');
            if (due.isBefore(now)) { groupsData.overdue.push(task); }
            else if (due.isSame(now)) { groupsData.today.push(task); }
            else if (due.isSame(now.clone().add(1, 'day'))) { groupsData.tomorrow.push(task); }
            else if (due.isSameOrBefore(now.clone().add(7, 'days'))) { groupsData.next7days.push(task); }
            else { groupsData.future.push(task); }
        });

        const icons = settings.taskGroupIcons || DEFAULT_SETTINGS.taskGroupIcons;
        const groupOrder = [
            { key: 'overdue', title: 'Overdue', icon: icons.overdue, color: settings.taskGroupColorOverdue },
            { key: 'today', title: 'Today', icon: icons.today, color: settings.taskGroupColorToday },
            { key: 'tomorrow', title: 'Tomorrow', icon: icons.tomorrow, color: settings.taskGroupColorTomorrow },
            { key: 'next7days', title: 'Next 7 days', icon: icons.next7days, color: settings.taskGroupColorNext7Days },
            { key: 'future', title: 'Future', icon: icons.future, color: settings.taskGroupColorFuture },
            { key: 'noDate', title: 'Someday', icon: icons.noDate, color: settings.taskGroupColorNoDate },
            { key: 'completed', title: 'Completed', icon: 'check-check', color: settings.taskGroupColorNoDate }


        ];

        const finalGroups = {};
        groupOrder.forEach(g => {
            const showGroup = settings.taskDateGroupsToShow.includes(g.key);
            let tasksInGroup = groupsData[g.key];

            if (g.key === 'completed') {
                const showCompletedSetting = this.plugin.settings.showCompletedTasksToday;
                const isSearching = this.tasksSearchTerm && this.tasksSearchTerm.trim().length > 0;

                if (isSearching) {
                    // CASE 1: USER IS SEARCHING
                    // Show ALL completed tasks that match the search (no date filter)
                    // We do NOT filter by 'today'.
                }
                else if (showCompletedSetting) {
                    // CASE 2: NO SEARCH, BUT SETTING IS ON
                    // Show only completed tasks for TODAY
                    const today = moment();
                    tasksInGroup = tasksInGroup.filter(t => {
                        // Ensure task has a done date and it is Today
                        return t.done?.moment && t.done.moment.isSame(today, 'day');
                    });
                }
                else {
                    // CASE 3: NO SEARCH, SETTING OFF
                    // Hide everything
                    tasksInGroup = [];
                }
            }

            // Check if we have tasks left to show
            const hasTasks = tasksInGroup && tasksInGroup.length > 0;

            // Logic to decide if group header renders
            const isCompletedGroup = g.key === 'completed';
            const shouldRender = (settings.taskDateGroupsToShow.includes(g.key) || isCompletedGroup) && hasTasks;

            if (shouldRender) {
                finalGroups[g.key] = {
                    ...g,
                    tasks: tasksInGroup
                };
            }
        });

        return finalGroups;
    }

    // Groups tasks by tag, adding metadata for rendering.
    groupTasksByTag(tasks) {
        const settings = this.plugin.settings;
        const groupedByTag = tasks.reduce((acc, task) => {
            const tags = task.tags.length > 0 ? task.tags.map(t => `#${t}`) : ['#untagged'];
            tags.forEach(tag => {
                const key = tag.toLowerCase();
                const cleanTag = tag.replace(/^#+\s*/, '');
                if (!acc[key]) acc[key] = { title: cleanTag, icon: settings.taskGroupIcons?.tag ?? tag, color: settings.taskGroupColorTag, tasks: [] };

                if (!acc[key]) {
                    acc[key] = {
                        title: tag,
                        icon: settings.taskGroupIcons?.tag || 'tag',
                        color: settings.taskGroupColorTag,
                        tasks: []
                    };
                }
                acc[key].tasks.push(task);
            });
            return acc;
        }, {});

        const sortedKeys = Object.keys(groupedByTag).sort((a, b) => a.localeCompare(b));
        const sortedGroups = {};
        for (const key of sortedKeys) {
            sortedGroups[key] = groupedByTag[key];
        }
        return sortedGroups;
    }

    // Renders a single task group container.
    renderTaskGroup(key, groupData) {
        const groupContainer = createDiv({ cls: 'cpwn-task-group-container', attr: { style: `background-color: ${groupData.color}` } });
        groupContainer.dataset.groupKey = key;

        const isCollapsed = this.plugin.settings.collapsedTaskGroups[key];
        if (isCollapsed) groupContainer.addClass('cpwn-is-collapsed');

        const header = groupContainer.createDiv({ cls: 'cpwn-task-group-header' });
        header.addEventListener('click', () => {

            const isCurrentlyCollapsed = groupContainer.classList.toggle('cpwn-is-collapsed');
            this.plugin.settings.collapsedTaskGroups[key] = isCurrentlyCollapsed;
            this.plugin.saveSettings();

            setIcon(collapseIcon, isCurrentlyCollapsed ? 'chevron-right' : 'chevron-down');

        });

        const headerContent = header.createSpan({ cls: 'cpwn-task-group-header-content' });
        const iconEl = headerContent.createSpan({ cls: 'icon' });
        setIcon(iconEl, groupData.icon); // Sets the group icon (e.g., calendar)
        headerContent.createSpan({ text: `${groupData.title} (${groupData.tasks.length})` });

        const collapseIcon = header.createSpan({ cls: 'cpwn-task-group-collapse-icon' });
        setIcon(collapseIcon, 'chevron-down');

        const taskListWrapper = groupContainer.createDiv('cpwn-task-list-wrapper');
        groupData.tasks.forEach(task => {
            const taskEl = this.renderTaskItem(task);
            taskListWrapper.appendChild(taskEl);
        });

        return groupContainer;
    }

    /**
    * Main entry point for rendering a task based on settings
    */
    renderTaskItem(task) {

        // Create the container
        const taskRow = createDiv({ cls: 'cpwn-task-row  cpwn-tasks-tab-row' });

        // Add dataset for your existing click logic/CSS
        taskRow.dataset.taskStatus = task.status.type;
        taskRow.dataset.key = this.getTaskKey(task);
        taskRow.dataset.taskSource = task.source || 'obsidian-tasks';

        //identifiers so toggleTaskCompletion can find this exact row
        taskRow.dataset.taskPath = task.path || '';
        taskRow.dataset.lineNumber = task.lineNumber == null ? '' : String(task.lineNumber);
        taskRow.dataset.todoistId = task.todoistId || '';
        taskRow.dataset.renderSig = this.getTaskRenderSignature(task);

        // Use the new renderer
        // This replaces the call to 'this.renderTaskFromLayout'
        const layoutId = this.plugin.settings.taskLayout || 'default';
        const customConfig = this.plugin.settings.customLayoutConfig;

        this.layoutRenderer.render(taskRow, task, layoutId, customConfig);

        // Re-attach the row-level click handler (from your old code)
        taskRow.addEventListener('click', (e) => {
            // Don't open file if clicking a checkbox or tag
            if (!e.target.closest('.cpwn-task-checkbox') &&
                !e.target.closest('.cpwn-task-checkbox-symbol') &&
                !e.target.closest('.cpwn-task-tag-pill')) {

                if (task.source === 'todoist') {
                    window.open(`todoist://task?id=${task.todoistId || task.id}`);
                } else {
                    this.app.workspace.openLinkText(task.path, '', false, { eState: { line: task.lineNumber } });
                }
            }
        });

        return taskRow;
    }

    // Updates an existing task row in the DOM.
    updateTaskItem(taskRowEl, task) {
        const renderSig = this.getTaskRenderSignature(task);
        if (taskRowEl.dataset.renderSig !== renderSig) {
            this.layoutRenderer.render(taskRowEl, task, this.plugin.settings.taskLayout || 'default', this.plugin.settings.customLayoutConfig);
            taskRowEl.dataset.renderSig = renderSig;
        }

        if (taskRowEl.dataset.taskStatus !== task.status.type) {
            const checkbox = taskRowEl.querySelector('.cpwn-task-checkbox-symbol');
            if (checkbox) {
                this.renderTaskSymbol(checkbox, task);  // No await
            }
            taskRowEl.dataset.taskStatus = task.status.type;
            taskRowEl.querySelector('.cpwn-task-text')?.classList.toggle('completed', task.status.type === 'DONE');
        }

        const textEl = taskRowEl.querySelector('.cpwn-task-text');
        if (textEl && textEl.textContent !== task.description) {
            textEl.empty();
            MarkdownRenderer.render(this.app, task.description, textEl, task.path, this);
        }
    }

    getTaskRenderSignature(task) {
        return [
            task.description || '',
            task.todoistDescription || '',
            task.status?.type || '',
            task.priority ?? '',
            task.dueDate || task.due?.moment?.format?.('YYYY-MM-DD') || '',
            (task.tags || []).join(',')
        ].join('|');
    }

    // Reconciles the list of tasks within a single group.
    reconcileTaskList(listWrapperEl, newTasks) {
        const existingTaskRows = new Map();
        listWrapperEl.querySelectorAll('.cpwn-task-row').forEach(row => {
            if (row.dataset.key) {
                existingTaskRows.set(row.dataset.key, row);
            }
        });

        let lastElement = null;
        newTasks.forEach(task => {
            const taskKey = this.getTaskKey(task);
            let taskEl = existingTaskRows.get(taskKey);

            if (taskEl) {
                this.updateTaskItem(taskEl, task);
                existingTaskRows.delete(taskKey);
            } else {
                taskEl = this.renderTaskItem(task);
            }

            if (lastElement) {
                lastElement.after(taskEl);
            } else {
                listWrapperEl.prepend(taskEl);
            }
            lastElement = taskEl;
        });

        existingTaskRows.forEach(row => row.remove());
    }

    // Reconciles the entire list of task groups.
    reconcileTaskGroups(newGroupData) {
        const existingGroups = new Map();
        this.tasksContentEl.querySelectorAll('.cpwn-task-group-container').forEach(groupEl => {
            if (groupEl.dataset.groupKey) {
                existingGroups.set(groupEl.dataset.groupKey, groupEl);
            }
        });

        const groupOrder = Object.keys(newGroupData);
        let lastElement = null;

        groupOrder.forEach(groupKey => {
            const groupData = newGroupData[groupKey];
            let groupEl = existingGroups.get(groupKey);

            if (groupEl) {
                const headerContent = groupEl.querySelector('.cpwn-task-group-header-content span:last-of-type');
                if (headerContent) {
                    headerContent.textContent = `${groupData.title} (${groupData.tasks.length})`;
                }
                this.reconcileTaskList(groupEl.querySelector('.cpwn-task-list-wrapper'), groupData.tasks);
                existingGroups.delete(groupKey);
            } else {
                groupEl = this.renderTaskGroup(groupKey, groupData);
            }

            if (lastElement) {
                lastElement.after(groupEl);
            } else {
                this.tasksContentEl.prepend(groupEl);
            }
            lastElement = groupEl;
        });

        existingGroups.forEach(groupEl => groupEl.remove());

        const emptyMessageEl = this.tasksContentEl.querySelector('.cpwn-task-group-empty-message');
        if (groupOrder.length === 0 && !emptyMessageEl) {
            const message = this.tasksSearchTerm ? 'No tasks match your search.' : 'No tasks found.';
            this.tasksContentEl.createDiv({ text: message, cls: 'cpwn-task-group-empty-message' });
        } else if (groupOrder.length > 0 && emptyMessageEl) {
            emptyMessageEl.remove();
        }
    }

    async waitForFileMutation(path, timeoutMs = 1500) {
        return new Promise((resolve) => {
            let done = false;
            const finish = () => { if (done) return; done = true; resolve(); };

            // Resolve on either metadata cache change or vault modify for this file
            const onMeta = this.app.metadataCache.on('changed', (file) => {
                if (file?.path === path) finish();
            });
            const onModify = this.app.vault.on('modify', (file) => {
                if (file?.path === path) finish();
            });

            // Ensure handlers are cleaned up by the plugin when the view unloads
            this.registerEvent(onMeta);
            this.registerEvent(onModify);

            window.setTimeout(finish, timeoutMs);
        });
    }

    // Prefer the Tasks plugin’s authoritative event
    async waitForTasksChangedOnce(timeoutMs = 500) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                this.app.workspace.offref(ref);
                resolve();
            };
            const ref = this.app.workspace.on('tasks-changed', finish);
            const timer = window.setTimeout(finish, timeoutMs);
        });
    }

    /**
     * Toggles the completion state of a task by modifying the source Markdown file.
     * @param {object} task The task object to toggle.
     */
    async toggleTaskCompletion(task) {
        if (task.source === 'todoist') {
            this.isTogglingTask = true;
            try {
                await this.taskProvider.toggleTask(task);
                this.allTasks = (this.allTasks || []).filter(t => this.getTaskKey(t) !== this.getTaskKey(task));
                await this.buildTasksByDateMap();
                this.reconcileCurrentTaskGroups();
                if (this.dashboardViewMode === 'tasks') {
                    this.lastTasksDashboardState = '';
                }
                new Notice('Todoist task completed.');
            } catch (err) {
                console.error('Error closing Todoist task', err);
                new Notice('Failed to complete Todoist task.');
            } finally {
                this.isTogglingTask = false;
            }
            return;
        }

        const tasksApi = this.app.plugins.plugins['obsidian-tasks-plugin']?.apiV1;
        if (!tasksApi) { new Notice('Tasks API not found.'); return; }

        const file = this.app.vault.getAbstractFileByPath(task.path);
        if (!(file instanceof TFile)) return;
        this.isTogglingTask = true;

        try {
            const content = await this.app.vault.read(file);
            const lines = content.split('\n');
            const currentLine = lines[task.lineNumber];
            if (currentLine === undefined) throw new Error('Task line not found.');

            const updatedLine = await tasksApi.executeToggleTaskDoneCommand(currentLine, task.path);
            lines.splice(task.lineNumber, 1, updatedLine);
            await this.app.vault.modify(file, lines.join('\n'));

            const updatedSymbol = updatedLine.match(/^\s*(?:[-*+]|\d+[.)])\s+\[([^\]])\]/)?.[1] ?? ' ';
            if (this.containerEl) {
                const rowSelector =
                    `.cpwn-tasks-tab-row[data-task-path="${task.path}"][data-line-number="${task.lineNumber}"]`;

                const tasksTabRow = this.containerEl.querySelector(rowSelector);

                if (tasksTabRow) {
                    const checkbox = tasksTabRow.querySelector('input.task-list-item-checkbox');
                    if (checkbox) {
                        const willBeDone = updatedSymbol !== ' ';
                        checkbox.checked = willBeDone;
                        checkbox.dataset.task = updatedSymbol;

                        if (willBeDone) {
                            checkbox.classList.add('is-checked');
                            tasksTabRow.classList.add('is-checked');
                            tasksTabRow.setAttribute('data-task', updatedSymbol);
                        } else {
                            checkbox.classList.remove('is-checked');
                            tasksTabRow.classList.remove('is-checked');
                            const symbol = updatedSymbol;
                            checkbox.dataset.task = symbol;
                            tasksTabRow.setAttribute('data-task', symbol);
                        }
                    }
                }
            }

            // --- NEW: UPDATE POPUP UI IMMEDIATELY ---
            if (this.popupEl) {
                // Find the task row in the popup using its file path and line number
                // Note: Ensure your row renderer adds these data attributes!
                const popupTaskRow = this.popupEl.querySelector(
                    `.cpwn-other-notes-popup-item[data-task-path="${task.path}"][data-line-number="${task.lineNumber}"]`
                );

                if (popupTaskRow) {
                    const checkbox = popupTaskRow.querySelector('input[type="checkbox"]');
                    if (checkbox) {
                        // Toggle the visual state
                        const willBeDone = updatedSymbol !== ' ';
                        checkbox.checked = willBeDone;
                        checkbox.dataset.task = updatedSymbol;

                        // Sync Classes (important for theme styles discussed earlier)
                        if (willBeDone) {
                            checkbox.addClass('is-checked');
                            popupTaskRow.addClass('is-checked');
                            popupTaskRow.setAttribute('data-task', updatedSymbol);
                        } else {
                            checkbox.removeClass('is-checked');
                            popupTaskRow.removeClass('is-checked');
                            popupTaskRow.setAttribute('data-task', ' '); // Reset to empty
                        }
                    }
                }
            }
        } catch (err) {
            console.error('Error toggling task', err);
            new Notice('Failed to toggle task.');
        } finally {
            this.isTogglingTask = false;
        }
    }

    // Refreshes the popup content with the latest data.
    async refreshPopup(popupArgs) {
        if (!popupArgs) return;
        const { targetEl, dateOrTitle, isMobile } = popupArgs;

        let freshData;

        // Logic to get fresh data for the popup
        if (typeof dateOrTitle === 'string') {
            // For dashboard summary widgets
            const originalTaskIds = new Set((popupArgs.dataByType.tasks || []).map(t => this.getTaskKey(t)));
            const freshTasks = this.allTasks.filter(t => originalTaskIds.has(this.getTaskKey(t)));
            freshData = { ...popupArgs.dataByType, tasks: freshTasks };
        } else {
            // For calendar day popups
            const dateKey = moment(dateOrTitle).format('YYYY-MM-DD');
            const freshTasks = this.tasksByDate.get(dateKey) || [];

            // Re-fetch other data types as they might have changed
            const dailyNoteFile = popupArgs.dataByType.daily?.[0]; // Assuming only one daily note
            freshData = {
                ...popupArgs.dataByType,
                tasks: freshTasks,
                daily: dailyNoteFile ? [this.app.vault.getAbstractFileByPath(dailyNoteFile.path)] : [],
            };
        }

        // Re-show the popup immediately with the fresh data.
        this.showFilePopup(targetEl, freshData, dateOrTitle, isMobile);
    }

    async refreshPopupContent() {
        if (!this.popupEl) return;

        const taskItems = this.popupEl.querySelectorAll('.cpwn-other-notes-popup-item');
        for (const itemEl of Array.from(taskItems)) {
            const itemKey = itemEl.dataset.taskSource === 'todoist'
                ? `todoist:${itemEl.dataset.todoistId}`
                : `${itemEl.dataset.taskPath}#${itemEl.dataset.lineNumber}`;
            const freshTask = this.allTasks.find(t => this.getTaskKey(t) === itemKey);

            if (freshTask) {
                // Checkbox logic...
                const checkbox = itemEl.querySelector('.cpwn-task-checkbox-symbol');
                if (checkbox) {
                    this.renderTaskSymbol(checkbox, freshTask);
                }

                itemEl.querySelector('.cpwn-task-text')?.classList.toggle('completed', freshTask.status.type === 'DONE');

                // FIX: Target the Markdown span specifically so we don't kill the icon/wrapper
                let textSpan = itemEl.querySelector('.cpwn-task-text-markdown');
                if (!textSpan) textSpan = itemEl.querySelector('.cpwn-task-text'); // Fallback

                if (textSpan && textSpan.textContent !== freshTask.description) {
                    textSpan.empty();
                    await MarkdownRenderer.render(this.app, freshTask.description, textSpan, freshTask.path, this);
                }
            }
        }
    }

    /**
     * Opens the scratchpad note in a new or current tab.
     */
    async openScratchpadFile(forceNewTab = false) {
        const path = this.plugin.settings.fixedNoteFile;

        if (this.app.isMobile) {
            let file = this.app.vault.getAbstractFileByPath(path);
            if (!file) {
                try {
                    file = await this.app.vault.create(path, '');
                } catch (err) {
                    new Notice('Failed to create scratchpad file.');
                    console.error(err);
                    return;
                }
            }

            if (file instanceof TFile) {
                // The `true` argument forces a new leaf, which reliably brings the note to the front on mobile.
                this.app.workspace.getLeaf(true).openFile(file);
            } else {
                new Notice('Scratchpad path is invalid or could not be created.');
            }
            return;
        }

        // First, try to find an already open leaf for this file.
        let targetLeaf = this.app.workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === path);
        if (targetLeaf) { this.app.workspace.revealLeaf(targetLeaf); return; }

        let file = this.app.vault.getAbstractFileByPath(path);
        // If the file doesn't exist, create it.
        if (!file) file = await this.app.vault.create(path, "").catch(() => new Notice(`Failed to create scratchpad: ${path}`));

        //if (file instanceof TFile) this.app.workspace.getLeaf(this.plugin.settings.scratchpadOpenAction === 'new-tab').openFile(file);
        if (file instanceof TFile) {
            const openInNew = forceNewTab || this.plugin.settings.scratchpadOpenAction === 'new-tab';
            this.app.workspace.getLeaf(openInNew).openFile(file);
        }
    }

    queueScratchpadSave(text) {
        this.noteText = text;
        this.scratchpadRevision++;
        const path = this.scratchpadPath;
        if (!path) return;

        this.pendingScratchpadSave = { path, content: this.scratchpadFrontmatter + text };
        window.clearTimeout(this.scratchpadSaveTimeout);
        this.scratchpadSaveTimeout = window.setTimeout(() => this.flushScratchpadSave(), 500);
    }

    async flushScratchpadSave() {
        window.clearTimeout(this.scratchpadSaveTimeout);
        if (this.scratchpadWrite) return this.scratchpadWrite;
        if (!this.pendingScratchpadSave) return;

        // Keep the draft protected until the latest write has actually finished.
        this.scratchpadWrite = this.writeScratchpadDrafts();
        try {
            await this.scratchpadWrite;
        } finally {
            this.scratchpadWrite = null;
        }
    }

    async writeScratchpadDrafts() {
        while (this.pendingScratchpadSave) {
            const draft = this.pendingScratchpadSave;
            try {
                await this.saveFixedNote(draft.path, draft.content);
            } catch (error) {
                console.error('Could not save scratchpad', error);
                new Notice('Scratchpad save failed. Copy your edits before closing the view.');
                return;
            }
            if (this.pendingScratchpadSave === draft) this.pendingScratchpadSave = null;
        }
    }

    async saveFixedNote(path, contentToSave) {
        const folderPath = path.substring(0, path.lastIndexOf('/'));

        if (folderPath && !this.app.vault.getAbstractFileByPath(folderPath)) {
            await this.app.vault.createFolder(folderPath).catch(err => console.error("Error creating folder:", err));
        }

        let file = this.app.vault.getAbstractFileByPath(path);
        if (!file) {
            file = await this.app.vault.create(path, contentToSave);
        } else if (file instanceof TFile) {
            await this.app.vault.modify(file, contentToSave);
        }
    }

    async reloadScratchpad(beforeRender = false) {
        const path = this.plugin.settings.fixedNoteFile;
        const blocked = () => this.scratchpadClosed || this.pendingScratchpadSave ||
            (this.noteTextarea && document.activeElement === this.noteTextarea);
        if (blocked()) return;

        // A later read or keystroke invalidates this read, even if its save
        // finishes before the vault returns the old file contents.
        const revision = ++this.scratchpadRevision;
        const file = path && this.app.vault.getAbstractFileByPath(path);
        let content = '';
        if (file instanceof TFile) {
            try {
                content = await this.app.vault.read(file);
            } catch (error) {
                console.warn('Could not read scratchpad', error);
                return;
            }
        } else if (path && path === this.scratchpadPath) {
            // A file may briefly disappear during sync.
            return;
        }

        if (blocked() || revision !== this.scratchpadRevision || path !== this.plugin.settings.fixedNoteFile) return;
        this.scratchpadPath = path;
        if (this.noteTextarea?.disabled) {
            this.noteTextarea.disabled = false;
            this.noteTextarea.placeholder = '';
        }
        const { frontmatter, body } = this.getScratchpadParts(content);
        this.scratchpadFrontmatter = frontmatter;
        if (body === this.noteText) return;
        this.noteText = body;
        if (beforeRender) return;

        if (this.noteTextarea) this.noteTextarea.value = body;
        if (this.isScratchpadPreview) this.renderScratchpadContent();
        this.updateScratchpadSearchCount();
        this.updateScratchpadHighlights();
    }

    /**
     * Opens a daily note for a given date, creating it from a template if it doesn't exist.
     * @param {Date} date The date for the daily note.
     */
    async openDailyNote(date) {
        // 1. Get Core Daily Notes settings (Fallback to plugin settings)
        let coreSettings = {};
        try {
            const internalDailyNotes = this.app.internalPlugins.plugins['daily-notes'];
            if (internalDailyNotes && internalDailyNotes.enabled) {
                coreSettings = internalDailyNotes.instance.options;
            }
        } catch (e) {
            console.error("Failed to retrieve Core Daily Notes settings", e);
        }

        // Use Core settings if defined, otherwise use Plugin settings
        const dailyNotesFolder = coreSettings.folder !== undefined ? coreSettings.folder : this.plugin.settings.dailyNotesFolder;
        const dailyNoteDateFormat = coreSettings.format || this.plugin.settings.dailyNoteDateFormat;
        const dailyNoteTemplatePath = coreSettings.template || this.plugin.settings.dailyNoteTemplatePath;

        // Open action is specific to your plugin (keep as is)
        const dailyNoteOpenAction = this.plugin.settings.dailyNoteOpenAction;

        // 2. Construct the filename and path using the correct format
        const filename = formatDate(date, dailyNoteDateFormat);
        // Ensure we don't end up with double slashes if folder is empty
        const rawPath = dailyNotesFolder ? `${dailyNotesFolder}/${filename}.md` : `${filename}.md`;
        const path = rawPath.replace(/\/+/g, '/');

        // 3. Check if file exists
        let file = this.app.vault.getAbstractFileByPath(path);
        if (file) {
            // File already exists, just open it
            const leaf = this.app.workspace.getLeaf(dailyNoteOpenAction === 'new-tab');
            await leaf.openFile(file);
            return;
        }

        // --- File does NOT exist, proceed with creation ---
        const createNote = async (includeEvents = false) => {

            // 4. FIX: Ensure all parent folders exist (Recursive Creation)
            // This handles paths like "Areas/Daily Notes/2026/01"
            if (path.includes("/")) {
                const folderPath = path.substring(0, path.lastIndexOf("/"));
                const folders = folderPath.split("/");
                let currentBuildPath = "";

                for (const folder of folders) {
                    currentBuildPath = currentBuildPath === "" ? folder : `${currentBuildPath}/${folder}`;
                    const existingFolder = this.app.vault.getAbstractFileByPath(currentBuildPath);
                    if (!existingFolder) {
                        await this.app.vault.createFolder(currentBuildPath);
                    }
                }
            }

            // 5. Load template content
            let templateContent = "";
            let templatePath = dailyNoteTemplatePath;

            // 🔧 FIX: Add .md extension if missing
            if (templatePath && !templatePath.endsWith('.md')) {
                templatePath = `${templatePath}.md`;
                console.log("Added .md extension to template path:", templatePath);
            }

            const templateFile = templatePath ? this.app.vault.getAbstractFileByPath(templatePath) : null;

            if (templateFile instanceof TFile) {
                templateContent = await this.app.vault.read(templateFile);
                console.log("✓ Template loaded successfully, length:", templateContent.length);
            } else if (templatePath) {
                console.warn(`Template file not found at: ${templatePath}`);
            }

            // Create the note with the template content
            const newFile = await this.app.vault.create(path, templateContent);

            // Wait for Templater to process
            await new Promise(resolve => window.setTimeout(resolve, 300));

            // Open the note
            const leaf = this.app.workspace.getLeaf(dailyNoteOpenAction === "new-tab");
            await leaf.openFile(newFile);

            const placeholder = this.plugin.settings.calendarEventsPlaceholder || '%%CALENDAR_EVENTS%%';

            // If including events, proceed with injection
            if (includeEvents) {
                await new Promise(resolve => window.setTimeout(resolve, 1000)); // Delay

                // 1. Check for events in the map
                const dateKey = moment(date).format("YYYY-MM-DD");
                const eventsForDay = this.icsEventsByDate.get(dateKey);

                if (eventsForDay && eventsForDay.length > 0) {
                    // 2. Format the events into a string
                    const eventContent = this.formatEventsForTemplate(eventsForDay) || "";

                    // 3. Read the file *after* Templater has run
                    let currentContent = await this.app.vault.read(newFile);

                    // 4. Replace placeholder and save
                    if (currentContent.includes(placeholder)) {
                        const finalContent = currentContent.replace(placeholder, eventContent);
                        await this.app.vault.modify(newFile, finalContent);
                    } else {
                        console.error(`Placeholder "${placeholder}" not found in the note after creation. Templater might be removing it.`);
                    }
                } else {
                    console.warn("No events found for this date, so nothing to inject.");
                }
            }
            // Logic for removing placeholder when includeEvents is false
            else {
                await new Promise(resolve => window.setTimeout(resolve, 200));
                let currentContent = await this.app.vault.read(newFile);
                if (currentContent.includes(placeholder)) {
                    const finalContent = currentContent.replace(placeholder, "").trim();
                    await this.app.vault.modify(newFile, finalContent);
                }
            }
        };

        const hasTemplate = !!dailyNoteTemplatePath && dailyNoteTemplatePath.length > 0;

        // Modal Logic (Preserved)
        const dateKey = moment(date).format('YYYY-MM-DD');
        const eventsForDay = this.icsEventsByDate.get(dateKey);
        const friendlyDate = date.toLocaleDateString(undefined, {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });

        if (eventsForDay && eventsForDay.length > 0) {
            // --- Case 1: Events exist for the selected day ---
            new ActionChoiceModal(this.app,
                `Create daily note for ${friendlyDate}?`,
                "This day has calendar events. How would you like to proceed?",
                [{
                    text: hasTemplate ? 'Create with events & template' : 'Create with events',
                    cls: 'mod-cta',
                    action: () => createNote(true)
                }, {
                    text: hasTemplate ? 'Create from template only' : 'Create blank note',
                    action: () => createNote(false)
                }, {
                    text: 'Cancel',
                    action: () => { }
                }]
            ).open();
        } else {
            // --- Case 2: No events exist for the selected day ---
            new ActionChoiceModal(this.app,
                'Create daily note?',
                `A daily note for ${friendlyDate} does not exist. Would you like to create it?`,
                [{
                    text: hasTemplate ? 'Create from template' : 'Create blank note',
                    cls: 'mod-cta',
                    action: () => createNote(false)
                }, {
                    text: 'Cancel',
                    action: () => { }
                }]
            ).open();
        }
    }



    /*async openDailyNote(date) {
        const {
            dailyNotesFolder,
            dailyNoteDateFormat,
            dailyNoteTemplatePath,
            dailyNoteOpenAction
        } = this.plugin.settings;
        const filename = formatDate(date, dailyNoteDateFormat);
        const path = dailyNotesFolder ? `${dailyNotesFolder}/${filename}.md` : `${filename}.md`;

        let file = this.app.vault.getAbstractFileByPath(path);
        if (file) {
            // File already exists, just open it
            const leaf = this.app.workspace.getLeaf(dailyNoteOpenAction === 'new-tab');
            await leaf.openFile(file);
            return;
        }
        // --- File does NOT exist, proceed with creation ---
        // This inner function is now updated to handle Templater correctly
        const createNote = async (includeEvents = false) => {

            let templateContent = "";
            const templateFile = dailyNoteTemplatePath ? this.app.vault.getAbstractFileByPath(dailyNoteTemplatePath) : null;

            if (templateFile instanceof TFile) {
                templateContent = await this.app.vault.read(templateFile);
            } else {
                console.warn(`Template file not found at: ${dailyNoteTemplatePath}`);
            }

            // Create the note with the placeholder first
            const newFile = await this.app.vault.create(path, templateContent);

            // Open the note
            const leaf = this.app.workspace.getLeaf(dailyNoteOpenAction === "new-tab");
            await leaf.openFile(newFile);

            const placeholder = this.plugin.settings.calendarEventsPlaceholder || '%%CALENDAR_EVENTS%%';

            // If including events, proceed with injection
            if (includeEvents) {
                await new Promise(resolve => window.setTimeout(resolve, 1000)); // Delay

                // 1. Check for events in the map
                const dateKey = moment(date).format("YYYY-MM-DD");
                const eventsForDay = this.icsEventsByDate.get(dateKey);

                if (eventsForDay && eventsForDay.length > 0) {
                    // 2. Format the events into a string
                    const eventContent = this.formatEventsForTemplate(eventsForDay) || "";

                    // 3. Read the file *after* Templater has run
                    let currentContent = await this.app.vault.read(newFile);

                    // 4. Replace placeholder and save
                    if (currentContent.includes(placeholder)) {
                        const finalContent = currentContent.replace(placeholder, eventContent);
                        await this.app.vault.modify(newFile, finalContent);
                    } else {
                        console.error(`Placeholder "${placeholder}" not found in the note after creation. Templater might be removing it.`);
                    }
                } else {
                    console.warn("No events found for this date, so nothing to inject.");
                }
            }
            // Logic for removing placeholder when includeEvents is false can be added here if needed
            else {
                await new Promise(resolve => window.setTimeout(resolve, 200));
                let currentContent = await this.app.vault.read(newFile);
                if (currentContent.includes(placeholder)) {
                    const finalContent = currentContent.replace(placeholder, "").trim();
                    await this.app.vault.modify(newFile, finalContent);
                }
            }
        };

        const hasTemplate = !!dailyNoteTemplatePath && dailyNoteTemplatePath.length > 0;
        // The rest of logic remains unchanged.
        const dateKey = moment(date).format('YYYY-MM-DD');
        const eventsForDay = this.icsEventsByDate.get(dateKey);
        const friendlyDate = date.toLocaleDateString(undefined, {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });

        if (eventsForDay && eventsForDay.length > 0) {
            // --- Case 1: Events exist for the selected day ---
            new ActionChoiceModal(this.app,
                `Create daily note for ${friendlyDate}?`,
                "This day has calendar events. How would you like to proceed?",
                [{
                    // Button 1: Always includes events
                    text: hasTemplate ? 'Create with events & template' : 'Create with events',
                    cls: 'mod-cta',
                    action: () => createNote(true)
                }, {
                    // Button 2: Excludes events
                    text: hasTemplate ? 'Create from template only' : 'Create blank note',
                    action: () => createNote(false)
                }, {
                    text: 'Cancel',
                    action: () => { }
                }]
            ).open();
        } else {
            // --- Case 2: No events exist for the selected day ---
            new ActionChoiceModal(this.app,
                'Create daily note?',
                `A daily note for ${friendlyDate} does not exist. Would you like to create it?`,
                [{
                    // The main action button
                    text: hasTemplate ? 'Create from template' : 'Create blank note',
                    cls: 'mod-cta',
                    action: () => createNote(false) // No events to include, so always false
                }, {
                    text: 'Cancel',
                    action: () => { }
                }]
            ).open();
        }
    }*/
}
