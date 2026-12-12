<!--
SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
SPDX-FileCopyrightText: 2026 3D TEC <contacto@3dtec.pe>

SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
  <div
    v-if="model3d"
    class="cad-tree-dock"
    :class="{ 'cad-tree-dock--closed': !isOpen }"
  >
    <!-- Sliding Container (panel + attached side pull-tab) -->
    <div
      class="cad-tree-slider"
      :class="{ 'cad-tree-slider--resizing': isResizing }"
      :style="{
        width: `${panelWidth}px`,
        transform: isOpen ? 'translateX(0)' : `translateX(${panelWidth}px)`
      }"
    >
      <!-- Attached Pull Tab on the Left Edge -->
      <button
        type="button"
        class="cad-tree-pull-tab"
        :title="isOpen ? 'Hide Model Tree' : `Open Model Tree (${totalObjectCount} parts)`"
        @click="toggleOpen"
      >
        <v-icon size="16">{{ isOpen ? 'mdi-chevron-right' : 'mdi-chevron-left' }}</v-icon>
        <v-icon v-if="!isOpen" size="16" color="primary" class="mt-1">mdi-file-tree</v-icon>
        <span v-if="!isOpen && selectedCount > 0" class="cad-tree-tab-badge">{{ selectedCount }}</span>
      </button>

      <!-- Main Docked Panel -->
      <div
        class="cad-tree-panel d-flex flex-column"
        @contextmenu.prevent="openWorkspaceContextMenu($event)"
      >
        <!-- Left Edge Resize Handle -->
        <div
          class="cad-tree-resize-handle"
          title="Drag to resize panel"
          @mousedown.prevent="startResize"
        />

        <!-- Header -->
        <div class="cad-tree-header d-flex align-center justify-space-between px-2 py-1">
          <div class="d-flex align-center overflow-hidden">
            <v-icon size="16" color="primary" class="mr-1 flex-shrink-0">mdi-file-tree</v-icon>
            <span class="text-caption font-weight-bold text-truncate">Model Tree</span>
            <v-chip
              size="x-small"
              variant="tonal"
              color="primary"
              class="ml-1 px-1 font-weight-bold"
              style="height: 18px; font-size: 10px;"
            >
              {{ searchQueryTrimmed ? `${visibleRows.length}/${totalObjectCount}` : totalObjectCount }}
            </v-chip>
            <v-chip
              v-if="selectedCount > 0"
              size="x-small"
              variant="flat"
              color="primary"
              class="ml-1 px-1 font-weight-bold"
              style="height: 18px; font-size: 10px;"
            >
              {{ selectedCount }} sel.
            </v-chip>
          </div>

          <div class="d-flex align-center flex-shrink-0">
            <v-btn
              v-if="hasNestedNodes"
              icon
              size="x-small"
              variant="text"
              density="compact"
              @click="toggleExpandAll"
            >
              <v-icon size="16">{{ allExpanded ? 'mdi-collapse-all-outline' : 'mdi-expand-all-outline' }}</v-icon>
              <v-tooltip activator="parent" location="bottom">
                {{ allExpanded ? 'Collapse all' : 'Expand all' }}
              </v-tooltip>
            </v-btn>

            <v-btn
              icon
              size="x-small"
              variant="text"
              density="compact"
              @click="showAllObjects"
            >
              <v-icon size="16">mdi-eye-check-outline</v-icon>
              <v-tooltip activator="parent" location="bottom">Show all parts</v-tooltip>
            </v-btn>

            <v-btn
              v-if="selectedCount > 0"
              icon
              size="x-small"
              variant="text"
              density="compact"
              color="warning"
              @click="clearSelection"
            >
              <v-icon size="16">mdi-select-off</v-icon>
              <v-tooltip activator="parent" location="bottom">Clear selection ({{ selectedCount }})</v-tooltip>
            </v-btn>

            <v-btn
              icon
              size="x-small"
              variant="text"
              density="compact"
              @click="setOpen(false)"
            >
              <v-icon size="16">mdi-chevron-right</v-icon>
              <v-tooltip activator="parent" location="bottom">Slide panel away</v-tooltip>
            </v-btn>
          </div>
        </div>

        <!-- Search Filter -->
        <div class="px-2 pb-1 pt-1">
          <v-text-field
            v-model="searchQuery"
            density="compact"
            variant="outlined"
            placeholder="Filter parts..."
            prepend-inner-icon="mdi-magnify"
            clearable
            hide-details
            single-line
            class="cad-tree-search"
            @keydown.stop
          />
        </div>

        <v-divider />

        <!-- Tree List -->
        <div
          class="cad-tree-list flex-grow-1 overflow-y-auto py-1"
          @contextmenu.prevent.stop="openWorkspaceContextMenu($event)"
        >
          <div
            v-if="visibleRows.length === 0"
            class="text-caption text-medium-emphasis text-center py-4 px-2"
          >
            No matching parts found.
          </div>

          <div
            v-for="row in visibleRows"
            :key="row.uuid"
            class="cad-tree-row d-flex align-center px-1"
            :class="{
              'cad-tree-row--selected': isRowSelected(row.uuid),
              'cad-tree-row--hidden': !isRowVisible(row.uuid)
            }"
            :style="{ paddingLeft: `${4 + row.depth * 14}px` }"
            :title="`${row.title} (${row.type}) — Click to select, double-click to focus, right-click for actions`"
            @click="onRowClick($event, row)"
            @dblclick.stop="onRowDblClick(row)"
            @contextmenu.prevent.stop="openItemContextMenu($event, row)"
          >
            <!-- Expand/Collapse Chevron -->
            <button
              v-if="row.hasChildren"
              type="button"
              class="cad-tree-icon-btn mr-0"
              @click.stop="toggleExpand(row.uuid)"
              :title="isExpanded(row.uuid) ? 'Collapse' : 'Expand'"
            >
              <v-icon size="15">
                {{ isExpanded(row.uuid) ? 'mdi-chevron-down' : 'mdi-chevron-right' }}
              </v-icon>
            </button>
            <span v-else class="cad-tree-chevron-spacer" />

            <!-- Multi-Select Checkbox -->
            <button
              type="button"
              class="cad-tree-icon-btn"
              :class="{ 'text-primary': isRowSelected(row.uuid) }"
              :title="isRowSelected(row.uuid) ? 'Deselect' : 'Add to selection'"
              @click.stop="toggleRowCheckbox(row)"
            >
              <v-icon size="15">
                {{ isRowSelected(row.uuid) ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
              </v-icon>
            </button>

            <!-- Visibility Toggle -->
            <button
              type="button"
              class="cad-tree-icon-btn"
              :class="isRowVisible(row.uuid) ? '' : 'text-disabled'"
              :title="isRowVisible(row.uuid) ? 'Hide part (Space)' : 'Show part (Space)'"
              @click.stop="toggleVisibility(row)"
            >
              <v-icon size="15">
                {{ isRowVisible(row.uuid) ? 'mdi-eye-outline' : 'mdi-eye-off-outline' }}
              </v-icon>
            </button>

            <!-- Color Swatch / Type Icon -->
            <span
              v-if="row.colorHex && !row.isContainer"
              class="cad-tree-color-dot flex-shrink-0 mr-1"
              :style="{ backgroundColor: row.colorHex }"
            />
            <v-icon
              v-else
              size="14"
              class="mr-1 flex-shrink-0"
              :color="row.isExternalLink ? 'info' : 'medium-emphasis'"
            >
              {{ row.icon }}
            </v-icon>

            <!-- Label -->
            <span
              class="cad-tree-label text-caption text-truncate flex-grow-1"
              :class="{
                'font-weight-bold text-primary': isRowSelected(row.uuid),
                'text-disabled': !isRowVisible(row.uuid)
              }"
            >
              {{ row.title }}
            </span>

            <!-- External Linked File Info Button -->
            <button
              v-if="row.isExternalLink"
              type="button"
              class="cad-tree-icon-btn text-info"
              title="Open linked source file info"
              @click.stop="openAssemblyObjectInfoDialog(row.realName)"
            >
              <v-icon size="14">mdi-open-in-new</v-icon>
            </button>

            <!-- Row Actions Menu Trigger (matches right-click) -->
            <button
              type="button"
              class="cad-tree-icon-btn cad-tree-more-btn"
              title="Part actions (Right-click)"
              @click.stop="openItemContextMenu($event, row)"
            >
              <v-icon size="14">mdi-dots-vertical</v-icon>
            </button>
          </div>
        </div>

        <!-- Subtle Hint Footer -->
        <v-divider />
        <div class="cad-tree-footer px-2 py-1 d-flex align-center justify-space-between text-medium-emphasis">
          <span>Right-click: actions &amp; export</span>
          <span>2× click: focus</span>
        </div>
      </div>
    </div>
  </div>
  <AssemblyObjectInfoDialog ref="assemblyObjectInfoDialog" />
</template>

<script>
import AssemblyObjectInfoDialog from '@/components/AssemblyObjectInfoDialog.vue';

export default {
  name: "ObjectsListView",
  emits: ['selectGivenObject', 'update:modelValue'],
  components: { AssemblyObjectInfoDialog },
  props: {
    model: {
      type: Object,
      required: false,
    },
    modelValue: {
      type: Boolean,
      default: true,
    },
  },
  data: () => ({
    viewer: null,
    selectedObjsUuid: [],
    visibilityMap: {},
    visibilityVersion: 0,
    searchQuery: '',
    internalOpen: true,
    expandedUuids: [],
    panelWidth: 300,
    isResizing: false,
  }),
  watch: {
    modelValue: {
      immediate: true,
      handler(val) {
        this.internalOpen = val;
      },
    },
    viewer: {
      immediate: true,
      handler(newViewer) {
        if (this._unsubVisibility) {
          this._unsubVisibility();
          this._unsubVisibility = null;
        }
        if (this._unsubSelection) {
          this._unsubSelection();
          this._unsubSelection = null;
        }
        if (newViewer) {
          if (newViewer.onVisibilityChange) {
            this._unsubVisibility = newViewer.onVisibilityChange(() => {
              this.syncVisibilityMap();
            });
          }
          if (newViewer.onSelectionChange) {
            this._unsubSelection = newViewer.onSelectionChange(() => {
              this.syncSelection();
            });
          }
          this.syncVisibilityMap();
          this.syncSelection();
        }
      }
    },
    model3d: {
      immediate: true,
      handler(newModel) {
        if (newModel) {
          this.$nextTick(() => {
            this.syncVisibilityMap();
            this.syncSelection();
            this.expandRootContainers();
          });
        }
      }
    }
  },
  beforeUnmount() {
    if (this._unsubVisibility) {
      this._unsubVisibility();
      this._unsubVisibility = null;
    }
    if (this._unsubSelection) {
      this._unsubSelection();
      this._unsubSelection = null;
    }
  },
  computed: {
    isOpen() {
      return this.internalOpen;
    },
    model3d: vm => (vm.viewer ? vm.viewer.model : null),
    linkedObjects: vm => (vm.viewer ? vm.viewer.importer?.activeImporter?.document?.LinkedFiles?.() || {} : {}),
    searchQueryTrimmed() {
      return (this.searchQuery || '').trim().toLowerCase();
    },
    selectedCount() {
      return this.selectedObjsUuid.length;
    },
    selectedSet() {
      return new Set(this.selectedObjsUuid);
    },
    expandedSet() {
      return new Set(this.expandedUuids);
    },
    treeNodes() {
      if (!this.model3d) return [];
      const linked = this.linkedObjects;
      const buildNode = (modelObject, depth = 0) => {
        const type = modelObject.GetType ? modelObject.GetType() : (modelObject.type || 'Shape');
        const realName = modelObject.GetRealName ? modelObject.GetRealName() : (modelObject.realName || '');
        const label = modelObject.GetLabel ? modelObject.GetLabel() : (modelObject.name || realName || 'Part');
        const children = (modelObject.children && modelObject.children.length > 0)
          ? modelObject.children.map(child => buildNode(child, depth + 1))
          : [];
        const isExternalLink = Object.prototype.hasOwnProperty.call(linked, realName);
        const color = modelObject.GetColor ? modelObject.GetColor() : null;
        const colorHex = color && color.getHexString ? `#${color.getHexString()}` : null;

        let icon = 'mdi-cube-outline';
        if (isExternalLink || type.includes('Link')) {
          icon = 'mdi-link-variant';
        } else if (type.includes('Assembly')) {
          icon = 'mdi-puzzle-outline';
        } else if (children.length > 0 || type.includes('Group') || type === 'App::Part') {
          icon = 'mdi-folder-outline';
        }

        return {
          uuid: modelObject.uuid,
          title: label,
          realName,
          type,
          depth,
          colorHex,
          icon,
          isExternalLink,
          isContainer: children.length > 0,
          hasChildren: children.length > 0,
          children,
        };
      };

      const roots = this.model3d.GetRootObjects ? this.model3d.GetRootObjects() : [];
      return roots.map(root => buildNode(root, 0));
    },
    allContainerUuids() {
      const ids = [];
      const walk = (nodes) => {
        for (const n of nodes) {
          if (n.hasChildren) {
            ids.push(n.uuid);
            walk(n.children);
          }
        }
      };
      walk(this.treeNodes);
      return ids;
    },
    hasNestedNodes() {
      return this.allContainerUuids.length > 0;
    },
    allExpanded() {
      if (!this.hasNestedNodes) return false;
      const exp = this.expandedSet;
      return this.allContainerUuids.every(id => exp.has(id));
    },
    totalObjectCount() {
      let count = 0;
      const walk = (nodes) => {
        for (const n of nodes) {
          count++;
          if (n.children.length) walk(n.children);
        }
      };
      walk(this.treeNodes);
      return count;
    },
    visibleRows() {
      const query = this.searchQueryTrimmed;
      const exp = this.expandedSet;
      const rows = [];

      if (!query) {
        const walk = (nodes) => {
          for (const node of nodes) {
            rows.push(node);
            if (node.hasChildren && exp.has(node.uuid)) {
              walk(node.children);
            }
          }
        };
        walk(this.treeNodes);
        return rows;
      }

      const matchesQuery = (node) =>
        (node.title && node.title.toLowerCase().includes(query)) ||
        (node.realName && node.realName.toLowerCase().includes(query));

      const walkFiltered = (nodes) => {
        let anyMatched = false;
        for (const node of nodes) {
          const selfMatch = matchesQuery(node);
          const hasMatchingDescendant = (() => {
            const check = (children) => {
              for (const c of children) {
                if (matchesQuery(c)) return true;
                if (c.children.length && check(c.children)) return true;
              }
              return false;
            };
            return node.children.length ? check(node.children) : false;
          })();

          if (selfMatch || hasMatchingDescendant) {
            anyMatched = true;
            rows.push(node);
            if (node.children.length) {
              if (selfMatch && !hasMatchingDescendant) {
                if (exp.has(node.uuid)) {
                  const pushAll = (list) => {
                    for (const item of list) {
                      rows.push(item);
                      if (item.children.length && exp.has(item.uuid)) pushAll(item.children);
                    }
                  };
                  pushAll(node.children);
                }
              } else {
                walkFiltered(node.children);
              }
            }
          }
        }
        return anyMatched;
      };
      walkFiltered(this.treeNodes);
      return rows;
    },
  },
  methods: {
    setOpen(val) {
      this.internalOpen = !!val;
      this.$emit('update:modelValue', this.internalOpen);
    },
    toggleOpen() {
      this.setOpen(!this.internalOpen);
    },
    startResize(e) {
      const startX = e.clientX;
      const startWidth = this.panelWidth;
      this.isResizing = true;
      document.body.style.userSelect = 'none';
      const onMove = (ev) => {
        const delta = startX - ev.clientX;
        this.panelWidth = Math.min(520, Math.max(230, startWidth + delta));
      };
      const onUp = () => {
        this.isResizing = false;
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    setViewer(viewer) {
      this.viewer = viewer;
    },
    syncVisibilityMap() {
      if (!this.model3d) return;
      const map = {};
      const allObjs = this.model3d.GetObjects ? this.model3d.GetObjects() : [];
      for (const obj of allObjs) {
        map[obj.uuid] = obj.GetVisibility ? obj.GetVisibility() : true;
      }
      this.visibilityMap = map;
      this.visibilityVersion++;
    },
    syncSelection() {
      if (!this.viewer || !this.viewer.selectedObjs) {
        this.selectedObjsUuid = [];
        return;
      }
      this.selectedObjsUuid = this.viewer.selectedObjs.map(o => o.uuid);
    },
    expandRootContainers() {
      if (this.treeNodes.length > 0 && this.treeNodes.length <= 6) {
        const toExpand = this.treeNodes.filter(n => n.hasChildren).map(n => n.uuid);
        this.expandedUuids = Array.from(new Set([...this.expandedUuids, ...toExpand]));
      }
    },
    isExpanded(uuid) {
      return this.searchQueryTrimmed ? true : this.expandedSet.has(uuid);
    },
    toggleExpand(uuid) {
      const idx = this.expandedUuids.indexOf(uuid);
      if (idx > -1) {
        this.expandedUuids.splice(idx, 1);
      } else {
        this.expandedUuids.push(uuid);
      }
    },
    toggleExpandAll() {
      if (this.allExpanded) {
        this.expandedUuids = [];
      } else {
        this.expandedUuids = [...this.allContainerUuids];
      }
    },
    isRowSelected(uuid) {
      return this.selectedSet.has(uuid);
    },
    isRowVisible(uuid) {
      void this.visibilityVersion;
      if (this.visibilityMap && this.visibilityMap[uuid] !== undefined) {
        return this.visibilityMap[uuid];
      }
      if (this.model3d) {
        const obj = this.model3d.findObjectByUuid(uuid);
        if (obj && obj.GetVisibility) return obj.GetVisibility();
      }
      return true;
    },
    onRowClick(event, row) {
      if (!this.model3d || !this.viewer) return;
      const object3d = this.model3d.findObjectByUuid(row.uuid);
      if (!object3d) return;

      const isMulti = event.ctrlKey || event.metaKey || event.shiftKey;
      if (isMulti) {
        this.viewer.selectGivenObject(object3d, false);
      } else {
        const wasOnlySelected =
          this.viewer.selectedObjs.length === 1 &&
          this.viewer.selectedObjs[0].uuid === object3d.uuid;
        this.viewer.clearSelection(false);
        if (!wasOnlySelected) {
          this.viewer.selectGivenObject(object3d, false);
        }
      }
      this.syncSelection();
    },
    toggleRowCheckbox(row) {
      if (!this.model3d || !this.viewer) return;
      const object3d = this.model3d.findObjectByUuid(row.uuid);
      if (!object3d) return;

      const wasSelected = this.isRowSelected(row.uuid);
      const targets = [object3d, ...(object3d.GetAllChildren ? object3d.GetAllChildren() : [])];
      for (const obj of targets) {
        const objSelected = this.viewer.selectedObjs.some(s => s.uuid === obj.uuid);
        if (wasSelected === objSelected) {
          this.viewer.selectGivenObject(obj, false);
        }
      }
      this.syncSelection();
    },
    onRowDblClick(row) {
      if (!this.model3d || !this.viewer) return;
      const object3d = this.model3d.findObjectByUuid(row.uuid);
      if (!object3d) return;
      if (this.viewer.fitCameraToObject) {
        this.viewer.fitCameraToObject(object3d);
      }
    },
    openItemContextMenu(event, row) {
      if (!this.model3d || !this.viewer || !this.viewer.onContextMenuCallback) return;
      const modelObject = this.model3d.findObjectByUuid(row.uuid);
      if (!modelObject) return;

      this.viewer.onContextMenuCallback({
        clientX: event.clientX,
        clientY: event.clientY,
        modelObject,
        hitPoint: null,
      });
    },
    openWorkspaceContextMenu(event) {
      if (!this.viewer || !this.viewer.onContextMenuCallback) return;
      this.viewer.onContextMenuCallback({
        clientX: event.clientX,
        clientY: event.clientY,
        modelObject: null,
        hitPoint: null,
      });
    },
    selectListItem() {
      this.syncSelection();
    },
    clearSelection() {
      if (!this.viewer) return;
      this.viewer.clearSelection(false);
      this.syncSelection();
    },
    showAllObjects() {
      if (!this.viewer) return;
      if (this.viewer.showAllObjects) {
        this.viewer.showAllObjects();
      }
      this.syncVisibilityMap();
    },
    openAssemblyObjectInfoDialog(objectName) {
      if (this.model && Object.prototype.hasOwnProperty.call(this.linkedObjects, objectName)) {
        this.$refs.assemblyObjectInfoDialog.openDialog(this.model.file.directory._id, this.linkedObjects[objectName]);
      }
    },
    toggleVisibility(row) {
      if (!this.model3d) return;
      const object3d = this.model3d.findObjectByUuid(row.uuid);
      if (!object3d) return;

      if (this.viewer && this.viewer.toggleObjectVisibility) {
        this.viewer.toggleObjectVisibility(object3d);
      } else {
        object3d.ToggleVisibility();
        if (this.viewer && this.viewer.notifyVisibilityChange) {
          this.viewer.notifyVisibilityChange(object3d);
        }
      }
      this.syncVisibilityMap();
    },
  }
}
</script>

<style scoped>
.cad-tree-dock {
  position: fixed;
  top: calc(var(--v-layout-top, 0px) + 16px);
  bottom: calc(var(--v-layout-bottom, 0px) + 16px);
  right: calc(var(--v-layout-right, 56px) + 8px);
  z-index: 1002;
  pointer-events: none;
  overflow: visible;
  clip-path: inset(-12px 0px -12px -44px);
  user-select: none;
  -webkit-user-select: none;
}

.cad-tree-slider {
  position: relative;
  height: 100%;
  transition: transform 0.22s cubic-bezier(0.4, 0, 0.2, 1);
  pointer-events: none;
}

.cad-tree-slider--resizing {
  transition: none !important;
}

.cad-tree-pull-tab {
  position: absolute;
  top: 16px;
  left: -30px;
  width: 30px;
  min-height: 44px;
  padding: 6px 2px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.14);
  border-right: none;
  border-radius: 8px 0 0 8px;
  background-color: rgba(var(--v-theme-surface), 0.95);
  color: rgb(var(--v-theme-on-surface));
  box-shadow: -3px 2px 10px rgba(0, 0, 0, 0.18);
  cursor: pointer;
  pointer-events: auto;
  transition: background-color 0.15s ease;
}

.cad-tree-pull-tab:hover {
  background-color: rgb(var(--v-theme-surface));
}

.cad-tree-tab-badge {
  margin-top: 3px;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 8px;
  background-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
}

.cad-tree-panel {
  position: relative;
  width: 100%;
  height: 100%;
  pointer-events: auto;
  backdrop-filter: blur(14px);
  background-color: rgba(var(--v-theme-surface), 0.95);
  color: rgb(var(--v-theme-on-surface));
  border: 1px solid rgba(var(--v-theme-on-surface), 0.14);
  border-radius: 10px 0 0 10px;
  box-shadow: -6px 0 22px rgba(0, 0, 0, 0.2);
  overflow: hidden;
}

.cad-tree-resize-handle {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: ew-resize;
  z-index: 5;
}

.cad-tree-resize-handle::after {
  content: '';
  position: absolute;
  left: 1px;
  top: 0;
  bottom: 0;
  width: 2px;
  background: transparent;
  transition: background 0.15s;
}

.cad-tree-resize-handle:hover::after {
  background: rgba(var(--v-theme-primary), 0.5);
}

.cad-tree-header {
  min-height: 38px;
}

.cad-tree-search :deep(.v-field) {
  font-size: 12px;
  min-height: 30px;
}

.cad-tree-search :deep(.v-field__input) {
  min-height: 30px;
  padding-top: 2px;
  padding-bottom: 2px;
  font-size: 12px;
}

.cad-tree-list {
  min-height: 48px;
}

.cad-tree-row {
  height: 28px;
  cursor: pointer;
  border-radius: 5px;
  margin: 1px 4px;
  transition: background-color 0.12s ease;
}

.cad-tree-row:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.08);
}

.cad-tree-row--selected {
  background-color: rgba(var(--v-theme-primary), 0.16) !important;
}

.cad-tree-row--selected:hover {
  background-color: rgba(var(--v-theme-primary), 0.22) !important;
}

.cad-tree-row--hidden {
  opacity: 0.6;
}

.cad-tree-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  border-radius: 4px;
  cursor: pointer;
  flex-shrink: 0;
  opacity: 0.85;
  transition: background-color 0.12s ease, opacity 0.12s ease;
}

.cad-tree-icon-btn:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.12);
  opacity: 1;
}

.cad-tree-chevron-spacer {
  display: inline-block;
  width: 14px;
  flex-shrink: 0;
}

.cad-tree-color-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.28);
}

.cad-tree-label {
  font-size: 12.5px;
  line-height: 1.25;
}

.cad-tree-more-btn {
  opacity: 0;
}

.cad-tree-row:hover .cad-tree-more-btn,
.cad-tree-row--selected .cad-tree-more-btn {
  opacity: 0.85;
}

.cad-tree-footer {
  font-size: 10.5px;
  opacity: 0.8;
}
</style>
