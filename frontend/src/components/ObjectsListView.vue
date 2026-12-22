<!--
SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
SPDX-FileCopyrightText: 2026 3D TEC <contacto@3dtec.pe>

SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
  <div
    v-if="model3d"
    class="cad-overlay-root"
    :class="{
      'cad-overlay-root--open': isOpen,
      'cad-overlay-root--pinned-bg': pinnedBackdrop,
      'cad-overlay-root--resizing': isResizing
    }"
    :style="isOpen ? { width: `${panelWidth}px` } : undefined"
  >
    <!-- Collapsed Translucent Pill (top-left inside 3D viewport) -->
    <button
      v-if="!isOpen"
      type="button"
      class="cad-overlay-pill"
      :title="`Open Model Tree (${totalObjectCount} parts)`"
      @click="setOpen(true)"
    >
      <v-icon size="15" color="primary" class="mr-1">mdi-file-tree</v-icon>
      <span class="cad-overlay-pill-label">Model Tree</span>
      <span class="cad-overlay-count ml-1">({{ totalObjectCount }})</span>
      <span v-if="selectedCount > 0" class="cad-overlay-sel-badge ml-1">{{ selectedCount }}</span>
    </button>

    <!-- Expanded FreeCAD-Style Transparent Overlay Tree -->
    <div
      v-else
      class="cad-overlay-shell"
      @contextmenu.prevent="openWorkspaceContextMenu($event)"
    >
      <!-- Right-Edge Resize Handle -->
      <div
        class="cad-overlay-resize-handle"
        title="Drag to resize tree width"
        @mousedown.prevent="startResize"
      />

      <!-- Compact Header -->
      <div class="cad-overlay-header d-flex align-center justify-space-between px-2">
        <div class="d-flex align-center overflow-hidden">
          <v-icon size="15" color="primary" class="mr-1 flex-shrink-0">mdi-file-tree</v-icon>
          <span class="cad-overlay-title text-truncate">Model Tree</span>
          <span class="cad-overlay-count ml-1 flex-shrink-0">
            ({{ searchQueryTrimmed ? `${visibleRows.length}/${totalObjectCount}` : totalObjectCount }})
          </span>
          <span v-if="selectedCount > 0" class="cad-overlay-sel-badge ml-1 flex-shrink-0">
            {{ selectedCount }} sel.
          </span>
        </div>

        <div class="cad-overlay-actions d-flex align-center flex-shrink-0">
          <button
            type="button"
            class="cad-overlay-icon-btn"
            :class="{ 'text-primary': showSearch || !!searchQueryTrimmed }"
            title="Filter parts"
            @click="toggleSearch"
          >
            <v-icon size="15">mdi-magnify</v-icon>
          </button>

          <button
            v-if="hasNestedNodes"
            type="button"
            class="cad-overlay-icon-btn"
            :title="allExpanded ? 'Collapse all' : 'Expand all'"
            @click="toggleExpandAll"
          >
            <v-icon size="15">{{ allExpanded ? 'mdi-collapse-all-outline' : 'mdi-expand-all-outline' }}</v-icon>
          </button>

          <button
            type="button"
            class="cad-overlay-icon-btn"
            title="Show all parts"
            @click="showAllObjects"
          >
            <v-icon size="15">mdi-eye-check-outline</v-icon>
          </button>

          <button
            v-if="selectedCount > 0"
            type="button"
            class="cad-overlay-icon-btn text-warning"
            :title="`Clear selection (${selectedCount})`"
            @click="clearSelection"
          >
            <v-icon size="15">mdi-select-off</v-icon>
          </button>

          <button
            type="button"
            class="cad-overlay-icon-btn"
            :class="{ 'text-primary': pinnedBackdrop }"
            :title="pinnedBackdrop ? 'Switch to FreeCAD transparent overlay' : 'Keep soft frosted background'"
            @click="pinnedBackdrop = !pinnedBackdrop"
          >
            <v-icon size="14">{{ pinnedBackdrop ? 'mdi-layers' : 'mdi-layers-outline' }}</v-icon>
          </button>

          <button
            type="button"
            class="cad-overlay-icon-btn"
            title="Hide Model Tree"
            @click="setOpen(false)"
          >
            <v-icon size="15">mdi-chevron-left</v-icon>
          </button>
        </div>
      </div>

      <!-- Optional Search Bar (opens on click so it doesn't eat viewport space) -->
      <div v-if="showSearch || searchQueryTrimmed" class="cad-overlay-search-wrap px-2 pb-1 pt-1">
        <v-text-field
          ref="searchInput"
          v-model="searchQuery"
          density="compact"
          variant="outlined"
          placeholder="Filter parts..."
          prepend-inner-icon="mdi-magnify"
          clearable
          hide-details
          single-line
          class="cad-overlay-search"
          @keydown.stop
          @keydown.esc="closeSearch"
        />
      </div>

      <!-- Transparent Scrollable Tree Rows -->
      <div
        class="cad-overlay-list"
        @contextmenu.prevent.stop="openWorkspaceContextMenu($event)"
      >
        <div
          v-if="visibleRows.length === 0"
          class="cad-overlay-empty text-caption px-3 py-2"
        >
          No matching parts
        </div>

        <div
          v-for="row in visibleRows"
          :key="row.uuid"
          class="cad-overlay-row d-flex align-center"
          :class="{
            'cad-overlay-row--selected': isRowSelected(row.uuid),
            'cad-overlay-row--hidden': !isRowVisible(row.uuid),
            'cad-overlay-row--any-selected': selectedCount > 0
          }"
          :style="{ paddingLeft: `${6 + row.depth * 14}px` }"
          :title="`${row.title} (${row.type}) — Click: select • Ctrl+Click: multi • 2× click: focus • Right-click: menu`"
          @click="onRowClick($event, row)"
          @dblclick.stop="onRowDblClick(row)"
          @contextmenu.prevent.stop="openItemContextMenu($event, row)"
        >
          <!-- Subtle vertical indent guide -->
          <span
            v-for="lvl in row.depth"
            :key="lvl"
            class="cad-indent-guide"
            :style="{ left: `${10 + (lvl - 1) * 14}px` }"
          />

          <!-- Expand/Collapse Chevron -->
          <button
            v-if="row.hasChildren"
            type="button"
            class="cad-row-btn"
            :title="isExpanded(row.uuid) ? 'Collapse' : 'Expand'"
            @click.stop="toggleExpand(row.uuid)"
          >
            <v-icon size="14">
              {{ isExpanded(row.uuid) ? 'mdi-chevron-down' : 'mdi-chevron-right' }}
            </v-icon>
          </button>
          <span v-else class="cad-chevron-spacer" />

          <!-- Multi-Select Checkbox (subtle: revealed on hover or when selection active) -->
          <button
            type="button"
            class="cad-row-btn cad-row-check"
            :class="{ 'text-primary cad-row-check--visible': isRowSelected(row.uuid) }"
            :title="isRowSelected(row.uuid) ? 'Deselect' : 'Add to selection'"
            @click.stop="toggleRowCheckbox(row)"
          >
            <v-icon size="14">
              {{ isRowSelected(row.uuid) ? 'mdi-checkbox-marked' : 'mdi-checkbox-blank-outline' }}
            </v-icon>
          </button>

          <!-- Color Swatch / Type Icon -->
          <span
            v-if="row.colorHex && !row.isContainer"
            class="cad-color-dot flex-shrink-0 mr-1"
            :style="{ backgroundColor: row.colorHex }"
          />
          <v-icon
            v-else
            size="14"
            class="mr-1 flex-shrink-0 cad-type-icon"
            :color="row.isExternalLink ? 'info' : undefined"
          >
            {{ row.icon }}
          </v-icon>

          <!-- Label -->
          <span
            class="cad-row-label text-truncate flex-grow-1"
            :class="{
              'cad-row-label--selected': isRowSelected(row.uuid),
              'cad-row-label--hidden': !isRowVisible(row.uuid)
            }"
          >
            {{ row.title }}
          </span>

          <!-- HD Refined Badge -->
          <span
            v-if="isRowHd(row.uuid)"
            class="cad-hd-badge flex-shrink-0 mr-1"
            title="Refinado en HD"
          >HD</span>

          <!-- External Linked File Info Button -->
          <button
            v-if="row.isExternalLink"
            type="button"
            class="cad-row-btn text-info"
            title="Open linked source file info"
            @click.stop="openAssemblyObjectInfoDialog(row.realName)"
          >
            <v-icon size="13">mdi-open-in-new</v-icon>
          </button>

          <!-- Visibility Toggle (always shown when hidden; shown on hover when visible) -->
          <button
            type="button"
            class="cad-row-btn cad-row-eye"
            :class="{ 'cad-row-eye--hidden': !isRowVisible(row.uuid) }"
            :title="isRowVisible(row.uuid) ? 'Hide part (Space)' : 'Show part (Space)'"
            @click.stop="toggleVisibility(row)"
          >
            <v-icon size="14">
              {{ isRowVisible(row.uuid) ? 'mdi-eye-outline' : 'mdi-eye-off-outline' }}
            </v-icon>
          </button>

          <!-- Row Actions Menu Trigger (matches right-click) -->
          <button
            type="button"
            class="cad-row-btn cad-row-more"
            title="Part actions & export (Right-click)"
            @click.stop="openItemContextMenu($event, row)"
          >
            <v-icon size="14">mdi-dots-vertical</v-icon>
          </button>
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
    showSearch: false,
    pinnedBackdrop: false,
    internalOpen: true,
    expandedUuids: [],
    panelWidth: 268,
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
    toggleSearch() {
      this.showSearch = !this.showSearch;
      if (this.showSearch) {
        this.$nextTick(() => {
          const input = this.$refs.searchInput?.$el?.querySelector('input');
          if (input) input.focus();
        });
      } else {
        this.searchQuery = '';
      }
    },
    closeSearch() {
      this.searchQuery = '';
      this.showSearch = false;
    },
    startResize(e) {
      const startX = e.clientX;
      const startWidth = this.panelWidth;
      this.isResizing = true;
      document.body.style.userSelect = 'none';
      const onMove = (ev) => {
        const delta = ev.clientX - startX;
        this.panelWidth = Math.min(460, Math.max(210, startWidth + delta));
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
    isRowHd(uuid) {
      void this.visibilityVersion;
      if (!this.model3d) return false;
      const obj = this.model3d.findObjectByUuid(uuid);
      return Boolean(obj && obj.isHdRefined);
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
/* Anchored to top-left of the 3D viewport wrapper (always clears MainNavigationBar & bottom toolbar) */
.cad-overlay-root {
  position: absolute;
  top: 10px;
  left: 10px;
  bottom: 84px;
  z-index: 15;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  user-select: none;
  -webkit-user-select: none;
}

.cad-overlay-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.14);
  background-color: rgba(var(--v-theme-surface), 0.55);
  backdrop-filter: blur(8px);
  color: rgb(var(--v-theme-on-surface));
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.16s ease, box-shadow 0.16s ease;
}

.cad-overlay-pill:hover {
  background-color: rgba(var(--v-theme-surface), 0.88);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
}

/* FreeCAD Transparent Overlay Shell: transparent at rest, subtle frost on hover */
.cad-overlay-shell {
  position: relative;
  width: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  pointer-events: none;
  border-radius: 10px;
  border: 1px solid transparent;
  background-color: transparent;
  transition: background-color 0.2s ease, border-color 0.2s ease, backdrop-filter 0.2s ease, box-shadow 0.2s ease;
}

.cad-overlay-shell:hover,
.cad-overlay-root--pinned-bg .cad-overlay-shell,
.cad-overlay-root--resizing .cad-overlay-shell {
  pointer-events: auto;
  background-color: rgba(var(--v-theme-surface), 0.68);
  backdrop-filter: blur(10px);
  border-color: rgba(var(--v-theme-on-surface), 0.12);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.14);
}

.cad-overlay-resize-handle {
  position: absolute;
  right: -3px;
  top: 8px;
  bottom: 8px;
  width: 6px;
  cursor: ew-resize;
  z-index: 6;
  pointer-events: auto;
}

.cad-overlay-resize-handle::after {
  content: '';
  position: absolute;
  right: 2px;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
  background: transparent;
  transition: background 0.15s;
}

.cad-overlay-resize-handle:hover::after,
.cad-overlay-root--resizing .cad-overlay-resize-handle::after {
  background: rgba(var(--v-theme-primary), 0.55);
}

.cad-overlay-header {
  pointer-events: auto;
  min-height: 32px;
  border-radius: 9px 9px 0 0;
  color: rgb(var(--v-theme-on-surface));
  text-shadow:
    0 1px 2px rgba(var(--v-theme-surface), 0.9),
    0 0 6px rgba(var(--v-theme-surface), 0.75);
}

.cad-overlay-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.cad-overlay-count {
  font-size: 11px;
  opacity: 0.72;
  font-weight: 500;
}

.cad-overlay-sel-badge {
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 999px;
  background-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
  text-shadow: none;
}

.cad-hd-badge {
  font-size: 9px;
  font-weight: 800;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  letter-spacing: 0.03em;
  background-color: rgba(16, 185, 129, 0.22);
  color: #10b981;
  border: 1px solid rgba(16, 185, 129, 0.45);
  text-shadow: none;
}

.cad-overlay-actions {
  opacity: 0.55;
  transition: opacity 0.15s ease;
}

.cad-overlay-shell:hover .cad-overlay-actions,
.cad-overlay-root--pinned-bg .cad-overlay-actions {
  opacity: 1;
}

.cad-overlay-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.cad-overlay-icon-btn:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.12);
}

.cad-overlay-search-wrap {
  pointer-events: auto;
}

.cad-overlay-search :deep(.v-field) {
  font-size: 12px;
  min-height: 28px;
  background-color: rgba(var(--v-theme-surface), 0.65);
}

.cad-overlay-search :deep(.v-field__input) {
  min-height: 28px;
  padding-top: 2px;
  padding-bottom: 2px;
  font-size: 12px;
}

/* Scrollable list: custom thin transparent scrollbar */
.cad-overlay-list {
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 4px 6px 2px;
  pointer-events: none;
  scrollbar-width: thin;
  scrollbar-color: rgba(var(--v-theme-on-surface), 0.22) transparent;
}

.cad-overlay-shell:hover .cad-overlay-list,
.cad-overlay-root--pinned-bg .cad-overlay-list {
  pointer-events: auto;
}

.cad-overlay-empty {
  pointer-events: auto;
  opacity: 0.72;
  color: rgb(var(--v-theme-on-surface));
}

.cad-overlay-row {
  position: relative;
  pointer-events: auto;
  height: 25px;
  padding-right: 4px;
  border-radius: 5px;
  cursor: pointer;
  color: rgb(var(--v-theme-on-surface));
  text-shadow:
    0 1px 2px rgba(var(--v-theme-surface), 0.92),
    0 0 7px rgba(var(--v-theme-surface), 0.78);
  transition: background-color 0.12s ease;
}

.cad-overlay-row:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.10);
}

.cad-overlay-row--selected {
  background-color: rgba(var(--v-theme-primary), 0.20) !important;
}

.cad-overlay-row--selected:hover {
  background-color: rgba(var(--v-theme-primary), 0.28) !important;
}

.cad-overlay-row--hidden {
  opacity: 0.55;
}

.cad-indent-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background-color: rgba(var(--v-theme-on-surface), 0.14);
  pointer-events: none;
}

.cad-chevron-spacer {
  display: inline-block;
  width: 18px;
  flex-shrink: 0;
}

.cad-row-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 0.12s ease, background-color 0.12s ease;
}

.cad-row-btn:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.14);
}

/* Progressive disclosure: hide noisy checkboxes/eyes/more until hover or active state */
.cad-row-check {
  width: 0;
  overflow: hidden;
  opacity: 0;
  margin-right: 0;
  transition: width 0.12s ease, opacity 0.12s ease;
}

.cad-overlay-row:hover .cad-row-check,
.cad-overlay-row--any-selected .cad-row-check,
.cad-row-check--visible {
  width: 18px;
  opacity: 0.9;
  margin-right: 2px;
}

.cad-row-eye {
  opacity: 0;
}

.cad-overlay-row:hover .cad-row-eye,
.cad-row-eye--hidden {
  opacity: 0.85;
}

.cad-row-more {
  opacity: 0;
}

.cad-overlay-row:hover .cad-row-more,
.cad-overlay-row--selected .cad-row-more {
  opacity: 0.85;
}

.cad-color-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.35);
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.25);
}

.cad-type-icon {
  opacity: 0.82;
}

.cad-row-label {
  font-size: 12px;
  line-height: 1.25;
  font-weight: 500;
}

.cad-row-label--selected {
  font-weight: 700;
  color: rgb(var(--v-theme-primary));
}

.cad-row-label--hidden {
  font-style: italic;
}
</style>
