<!--
SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
SPDX-FileCopyrightText: 2026 3D TEC <contacto@3dtec.pe>

SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
  <v-dialog
    v-model="dialog"
    width="auto"
  >
    <v-card width="620" max-height="850">
      <template v-slot:title>
        <div class="text-center font-weight-bold">Export Model</div>
      </template>
      <v-progress-linear
        :active="isExportInProgress"
        indeterminate
        absolute
        bottom
        color="primary"
      ></v-progress-linear>
      <v-card-text>
        <v-alert
          variant="outlined"
          type="warning"
          border="top"
          class="text-left mb-3"
          v-if="user && !constraints.canExportModel"
        >
          Please upgrade your plan in order to export model into all formats. In <b>Solo</b> tier, you are only allowed to download the original model file.
        </v-alert>
        <v-alert
          variant="outlined"
          type="warning"
          border="top"
          class="text-left mb-3"
          v-if="!isAuthenticated"
        >
          <span v-if="sharedModel && sharedModel.canDownloadDefaultModel">You can only export original model without Login.</span>
          <span v-else>Need to Login to export model.</span>
        </v-alert>

        <!-- Scope selection (Selected Objects vs Entire Model) -->
        <div class="mb-4 pa-3 rounded" style="background-color: rgba(var(--v-theme-on-surface), 0.04); border: 1px solid rgba(var(--v-theme-outline), 0.2);">
          <div class="text-subtitle-2 font-weight-bold mb-2 d-flex align-center">
            <v-icon size="small" class="mr-2" color="primary">mdi-select-all</v-icon>
            Export Scope
          </div>
          <v-radio-group
            v-model="exportScope"
            density="compact"
            hide-details
            :disabled="isExportInProgress"
          >
            <v-radio
              value="selected"
              :disabled="selectedCount === 0"
              color="primary"
            >
              <template v-slot:label>
                <div class="d-flex align-center">
                  <span class="font-weight-medium">Selected objects only</span>
                  <v-chip
                    size="x-small"
                    class="ml-2 font-weight-bold"
                    :color="selectedCount > 0 ? 'primary' : 'default'"
                    variant="tonal"
                  >
                    {{ selectedCount }} selected
                  </v-chip>
                </div>
              </template>
            </v-radio>
            <v-radio
              value="all"
              label="Entire model (all objects)"
              color="primary"
            ></v-radio>
          </v-radio-group>

          <div v-if="exportScope === 'selected' && selectedCount > 0" class="text-caption text-medium-emphasis mt-2 pl-1">
            <b>Selected items:</b> {{ selectedNamesList.slice(0, 4).join(', ') }}{{ selectedNamesList.length > 4 ? ` (+${selectedNamesList.length - 4} more)` : '' }}
          </div>
          <div v-else-if="selectedCount === 0" class="text-caption text-medium-emphasis mt-1 pl-1">
            <v-icon size="x-small" class="mr-1">mdi-information-outline</v-icon>
            No objects currently selected. Select parts in the 3D viewer or parts tree to export only a selection.
          </div>
        </div>

        <v-select
          ref="inputFormatField"
          v-model="format"
          :items="formats"
          :disabled="isExportInProgress"
          required
          density="comfortable"
          label="Select file format"
          class="mt-1"
        ></v-select>

        <div v-if="exportScope === 'selected' && (format === 'STL' || format === 'OBJ')" class="text-caption text-success mt-1 pl-1 d-flex align-center">
          <v-icon size="x-small" color="success" class="mr-1">mdi-lightning-bolt</v-icon>
          Instant direct export of selected mesh geometry.
        </div>
      </v-card-text>
      <v-card-actions class="justify-center pb-4">
        <v-btn
          color="cancel"
          variant="elevated"
          @click="dialog = false; isExportInProgress = false"
        >Cancel</v-btn>
        <v-btn
          color="primary"
          variant="elevated"
          @click="runExportCmd"
          :disabled="!format || isExportInProgress || (exportScope === 'selected' && selectedCount === 0) || (!isAuthenticated && !(format === exportDefaultModelLabel())) || (user && !constraints.canExportModel && !(format === exportDefaultModelLabel()))"
        >Download</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script>
import axios from 'axios';
import { models } from '@feathersjs/vuex';
import { mapState, mapGetters } from 'vuex';
import { exportMeshesToBinarySTL, exportMeshesToOBJ } from '@/threejs/libs/export/meshexporter';

const { Model, SharedModel } = models.api;

const uploadEndpoint = `${import.meta.env.VITE_APP_API_URL}upload`

export default {
  name: 'ExportModelDialog',
  emits: ['exportModel'],
  props: {
    isActive: Boolean,
    model: Object,
    sharedModel: Object,
    sharedModelSubModel: Object,  // refs: sharedModel.model
    organizationConstraints: {
      type: Object,
      default: null
    },
    viewer: {
      type: Object,
      default: null
    }
  },
  data: () => ({
    dialog: false,
    valid: false,
    format: null,
    isExportInProgress: false,
    exportScope: 'all',
  }),
  computed: {
    ...mapState('auth', ['accessToken', 'user']),
    ...mapGetters('auth', ['isAuthenticated']),
    constraints: vm => vm.organizationConstraints || vm.user.constraint,
    mainModel: (vm) => {
      if (vm.sharedModel) {
        return vm.sharedModelSubModel;
      }
      return vm.model;
    },
    selectedModelObjects() {
      if (!this.viewer || !this.viewer.selectedObjs) return [];
      return this.viewer.selectedObjs;
    },
    selectedCount() {
      return this.selectedModelObjects.length;
    },
    selectedNamesList() {
      return this.selectedModelObjects.map(o => {
        return o.realName || o.name || (o.GetLabel ? o.GetLabel() : '');
      }).filter(Boolean);
    },
    formats: (vm) => {
      const outputFormats = [];

      if (vm.exportScope === 'selected') {
        // When exporting selected objects only, original raw file is not applicable (it's the full uploaded model)
        if (vm.model) {
          if (vm.model.haveWriteAccess) {
            return ['STEP', 'STL', 'OBJ', 'FCStd'];
          }
          return ['STEP', 'STL', 'OBJ'];
        }
        if (vm.sharedModel) {
          if (vm.sharedModel.canExportSTEP) outputFormats.push('STEP');
          if (vm.sharedModel.canExportSTL) outputFormats.push('STL');
          if (vm.sharedModel.canExportOBJ) outputFormats.push('OBJ');
          if (vm.sharedModel.canExportFCStd) outputFormats.push('FCStd');
        }
        return outputFormats.length > 0 ? outputFormats : ['STEP', 'STL', 'OBJ'];
      }

      // Exporting entire model
      if (vm.model) {
        if (vm.model.haveWriteAccess) {
          return [vm.exportDefaultModelLabel(), 'FCStd', 'STEP', 'STL', 'OBJ'];
        }
        return [vm.exportDefaultModelLabel()];
      }

      if (vm.sharedModel) {
        if (vm.sharedModel.canDownloadDefaultModel) {
          outputFormats.push(vm.exportDefaultModelLabel());
        }
        if (vm.sharedModel.canExportFCStd) {
          outputFormats.push('FCStd');
        }
        if (vm.sharedModel.canExportSTEP) {
          outputFormats.push('STEP');
        }
        if (vm.sharedModel.canExportSTL) {
          outputFormats.push('STL');
        }
        if (vm.sharedModel.canExportOBJ) {
          outputFormats.push('OBJ');
        }
      }
      return outputFormats;
    },
  },
  watch: {
    dialog(isOpen) {
      if (isOpen) {
        this.syncSelectionScope();
      }
    },
    exportScope(newScope) {
      if (newScope === 'selected') {
        if (this.format === this.exportDefaultModelLabel() || !this.format) {
          this.format = this.formats.includes('STEP') ? 'STEP' : (this.formats.includes('STL') ? 'STL' : this.formats[0]);
        }
      } else {
        if (!this.format) {
          this.format = this.exportDefaultModelLabel();
        }
      }
    },
    async 'mainModel.isExportSTLGenerated'(v) {
      if (v) {
        await this.downloadFile(this.mainModel);
      }
    },
    async 'mainModel.isExportFCStdGenerated'(v) {
      if (v) {
        await this.downloadFile(this.mainModel);
      }
    },
    async 'mainModel.isExportSTEPGenerated'(v) {
      if (v) {
        await this.downloadFile(this.mainModel);
      }
    },
    async 'mainModel.isExportOBJGenerated'(v) {
      if (v) {
        await this.downloadFile(this.mainModel);
      }
    },
  },
  methods: {
    syncSelectionScope() {
      if (this.selectedCount > 0) {
        this.exportScope = 'selected';
        if (this.format === this.exportDefaultModelLabel() || !this.format) {
          this.format = this.formats.includes('STEP') ? 'STEP' : 'STL';
        }
      } else {
        this.exportScope = 'all';
        if (!this.format) {
          this.format = this.exportDefaultModelLabel();
        }
      }
    },
    exportDefaultModelLabel() {
      const model = this.model || this.sharedModel?.model;
      if (!model || !model.file) return 'Original file';
      return `Original file (${model.file.custFileName})`;
    },
    getSelectedMeshes() {
      if (this.viewer && typeof this.viewer.getSelectedMeshes === 'function') {
        return this.viewer.getSelectedMeshes();
      }
      const meshes = [];
      const processed = new Set();
      const collect = (obj) => {
        if (!obj || processed.has(obj)) return;
        processed.add(obj);
        if (obj.meshes && obj.meshes.length > 0) {
          for (const m of obj.meshes) {
            if (m && m.isMesh) meshes.push(m);
          }
        }
        if (obj.object3d) {
          obj.object3d.traverse(node => {
            if (node && node.isMesh && !meshes.includes(node)) {
              meshes.push(node);
            }
          });
        }
        if (obj.children && obj.children.length > 0) {
          for (const child of obj.children) {
            collect(child);
          }
        }
      };
      for (const obj of this.selectedModelObjects) {
        collect(obj);
      }
      return [...new Set(meshes)];
    },
    async runExportCmd() {
      if (!this.format) {
        return;
      }
      this.isExportInProgress = true;

      // Case 1: Entire model original raw upload
      if (this.exportScope === 'all' && this.format === this.exportDefaultModelLabel()) {
        await this.downloadFile(this.model || this.sharedModel.model);
        return;
      }

      // Case 2: Selected objects exported to STL or OBJ -> Instant client-side mesh export!
      if (this.exportScope === 'selected' && (this.format === 'STL' || this.format === 'OBJ')) {
        try {
          const meshes = this.getSelectedMeshes();
          if (meshes && meshes.length > 0) {
            const custFileName = (this.model?.file?.custFileName || this.sharedModel?.model?.file?.custFileName || 'model');
            const baseName = custFileName.replace(/\.[^/.]+$/, '');
            const outName = `${baseName}-selected.${this.format.toLowerCase()}`;

            if (this.format === 'STL') {
              exportMeshesToBinarySTL(meshes, outName);
            } else {
              exportMeshesToOBJ(meshes, outName);
            }
            this.isExportInProgress = false;
            this.dialog = false;
            return;
          }
        } catch (err) {
          console.warn('[ExportModelDialog] Client-side mesh export failed, falling back to server:', err);
        }
      }

      // Case 3: Server-side worker export (FCStd, STEP, or fallback)
      const selectedNames = (this.exportScope === 'selected' && this.selectedCount > 0)
        ? this.selectedNamesList
        : [];

      const data = {
        shouldStartFCStdExport: this.format === 'FCStd',
        shouldStartSTEPExport: this.format === 'STEP',
        shouldStartSTLExport: this.format === 'STL',
        shouldStartOBJExport: this.format === 'OBJ',
        selectedObjects: selectedNames
      };

      if (this.model) {
        await this.model.patch({ data: data });
      }

      if (this.sharedModel) {
        await this.sharedModel.patch({ 'data': { 'model': data } });

        if (!this.accessToken) {
          let callCounts = 0;
          const intervalId = setInterval(
            async () => {
              const sharedModel = await SharedModel.get(this.sharedModel._id);
              if (this.format === 'FCStd' && sharedModel.model.isExportFCStdGenerated) {
                clearInterval(intervalId);
              } else if (this.format === 'STEP' && sharedModel.model.isExportSTEPGenerated) {
                clearInterval(intervalId);
              } else if (this.format === 'STL' && sharedModel.model.isExportSTLGenerated) {
                clearInterval(intervalId);
              } else if (this.format === 'OBJ' && sharedModel.model.isExportOBJGenerated) {
                clearInterval(intervalId);
              }
              callCounts += 1;
              if (callCounts >= 2) {
                clearInterval(intervalId);
              }
            }, 3000
          );
        }
      }
    },
    async downloadFile(model) {
      let fileEndpoint;
      let fileName;
      const custFileName = model.custFileName || model.file.custFileName;
      if (this.format === this.exportDefaultModelLabel()) {
        fileEndpoint = `${uploadEndpoint}/${model.uniqueFileName}`;
        fileName = custFileName;
      } else {
        fileEndpoint = `${uploadEndpoint}/${model._id}_export.${this.format}`;
        const prefix = (this.exportScope === 'selected' && this.selectedCount > 0) ? '-selected' : '';
        fileName = `${custFileName.replace(/\.[^/.]+$/, '')}${prefix}-export.${this.format.toLowerCase()}`;
      }

      await axios(
        {
          method: 'GET',
          url: fileEndpoint,
          params: this.sharedModel ? { modelId: model._id.toString() } : {},
          headers: {
            Authorization: `Bearer ${this.accessToken}`
          }
        }
      ).then(async (res) => {
        await axios(
          {
            url: res.data.url,
            method: 'GET',
            responseType: 'blob',
          }).then((res) => {
          const file = window.URL.createObjectURL(new Blob([res.data]));
          const docUrl = document.createElement('a');
          docUrl.href = file;
          docUrl.setAttribute('download', fileName);
          document.body.appendChild(docUrl);
          docUrl.click();
          this.isExportInProgress = false;
          this.dialog = false;
        });
      });
    },
  },
}
</script>

<style scoped>
</style>
