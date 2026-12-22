// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
// SPDX-FileCopyrightText: 2026 Amritpal Singh <amrit3701@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';
import occtimportjs from 'occt-import-js';
import { Model } from '../model/model.js';
import {ModelObject3D, ModelObjectType} from '../model/object.js';
import { GetFileExtension } from '../utils/fileutils.js';
import { ArrayBufferToUtf8String } from '../utils/bufferutils.js';
import { Property, PropertyGroup, PropertyType } from '../model/property.js';
import { readShapeAppearance, readColorList, intToRgba, cullDegenerateFaces, buildMesh } from './utils.js';
import { createLoadTelemetry } from '@/utils/viewerTelemetry';

import * as fflate from 'fflate';
import { OBJ_COLOR } from '@/threejs/libs/constants';

const DocumentInitResult =
  {
      Success : 0,
      NoDocumentXml : 1
  };


class FreeCadObject
{
    constructor (name, type)
    {
        this.name = name;
        this.type = type;
        this.shapeName = null;
        this.isVisible = false;
        this.color = null;
        this.faceColors = null;
        this.fileName = null;
        this.fileContent = null;
        this.inLinkCount = 0;
        this.properties = null;
        this.childs = [];
        this.parent = null;
        this.linkedObjectName = null;
        this.overrideMaterial = false;
        this.isGroupContainer = false;
        this.shapeAppearanceColor = null;
        this.shapeColor = null;
        this.shapeMaterialColor = null;
        this.materialList = null;
        this.transparency = 0;
    }

    IsContainerObject ()
    {
        // PartDesign::Body is a single solid part whose final BRep lives on the Body itself,
        // never an assembly container of independent sub-parts.
        if (this.type === 'PartDesign::Body') {
            return false;
        }
        const containerTypes = [
            'Assembly::AssemblyObject',
            'Assembly::JointGroup',
            'Part::Compound',
            'Part::Compound2',
            'Part::CompoundFilter',
            'App::LinkGroup',
            'App::Part',
            'App::DocumentObjectGroup',
            'App::GeometryPython'
        ];
        return containerTypes.includes(this.type) || this.isGroupContainer;
    }

    IsLinkObject ()
    {
        if (this.IsContainerObject()) {
            return false;
        }
        return this.type === 'App::Link' || this.type === 'Assembly::AssemblyLink' || this.type === 'App::LinkElement' || this.type === 'App::LinkPython';
    }

    IsEffectiveVisible ()
    {
        if (this.parent) {
            return this.parent.IsEffectiveVisible();
        }
        return this.isVisible;
    }

    IsConvertible ()
    {
        // Container objects with children must be rendered as hierarchical THREE.Groups, not monolithic shapes
        if (this.IsContainerObject() && this.childs.length > 0) {
            return false;
        }
        // Link objects are rendered as instances of their linked target
        if (this.IsLinkObject()) {
            return false;
        }
        // PartDesign features (Pad, Pocket, Hole, etc.) are internal modeling steps of a Body and must not be rendered separately
        if (this.type.startsWith('PartDesign::') && this.type !== 'PartDesign::Body') {
            return false;
        }
        if (this.parent && this.parent.type === 'PartDesign::Body') {
            return false;
        }
        if (this.fileName === null || this.fileContent === null || this.fileContent.length === 0 || this.fileContent.byteLength === 0) {
            return false;
        }
        if (!this.IsEffectiveVisible() && this.inLinkCount === 0) {
            return false;
        }

        if (this.inLinkCount > 0) {
            return true;
        }
        return true;
    }

    GetColor() {
      if (this.color) {
        return this.color;
      }
      if (this.parent && this.parent.GetColor) {
        const parentColor = this.parent.GetColor();
        if (parentColor) return parentColor;
      }
      return new THREE.Color(OBJ_COLOR);

    }

    IsAssemblyObject() {
      return this.type === 'Assembly::AssemblyObject';
    }
}

class FreeCadDocument
{
    constructor ()
    {
        this.files = null;
        this.properties = null;
        this.objectNames = [];
        this.objectData = new Map ();
        this.documentXml = null;
        this.linkTargets = new Map ();
        this.groups = new Map ();
        this.appearances = new Map ();
    }

    Init (fileContent)
    {
        let fileContentBuffer = new Uint8Array (fileContent);
        this.files = fflate.unzipSync (fileContentBuffer);
        if (!this.LoadDocumentXml ()) {
            return DocumentInitResult.NoDocumentXml;
        }

        this.LoadGuiDocumentXml ();
        return DocumentInitResult.Success;

    }

    GetObjectListToConvert ()
    {
        let objectList = [];
        for (let objectName of this.objectNames) {
            let object = this.objectData.get (objectName);
            if (!object.IsConvertible ()) {
                continue;
            }
            objectList.push (object);
        }
        return objectList;
    }

    IsSupportedType (type, name)
    {
        if (name === 'PropertyBag') {
            return true;
        }
        if (type === 'Assembly::AssemblyObject' || type === 'Assembly::JointGroup' || type === 'Assembly::AssemblyLink') {
          return true;
        }
        if (type === 'Image::ImagePlane') {
          return true;
        }
        if (type.startsWith ('App::Link') || type === 'App::Part' || type === 'App::DocumentObjectGroup' || type === 'App::GeometryPython') {
            return true;
        }
        if (type === 'PartDesign::Body') {
            return true;
        }
        if (!type.startsWith ('Part::')) {
            return false;
        }
        if (type.indexOf ('Part2D') !== -1) {
            return false;
        }
        return true;
    }

    HasFile (fileName)
    {
        return (fileName in this.files);
    }

    LinkedFiles() {
      if (this.documentXml === null) {
        return false;
      }

      let linkedFiles = {};
      let linkedObjectsName = [];

      let objectsElements = this.documentXml.getElementsByTagName('Objects');
      for (let objectsElement of objectsElements) {
        let objectElements = objectsElement.getElementsByTagName('Object');
        for (let objectElement of objectElements) {
          let name = objectElement.getAttribute('name');
          let type = objectElement.getAttribute('type');
          if (type === 'App::Link') {
            linkedObjectsName.push(name)
          }
        }
      }

      let objectDataElements = this.documentXml.getElementsByTagName('ObjectData');
      for (let objectsElement of objectDataElements) {
        let objectElements = objectsElement.getElementsByTagName('Object');
        for (let objectElement of objectElements) {
          let objectName = objectElement.getAttribute('name');
          let properties = objectElement.getElementsByTagName('Property');
          for (let propertyElement of properties) {
            let name = propertyElement.getAttribute('name');
            if (name === 'LinkedObject' && linkedObjectsName.includes(objectName)) {
              let xLinkElement = propertyElement.getElementsByTagName('XLink')[0];
              let fileName = xLinkElement.getAttribute('file');
              linkedFiles[objectName] = fileName;
            } else if (name === 'SourceFile') {
              // set by the KiCad converter on components placed from project-folder models
              linkedFiles[objectName] = propertyElement.getElementsByTagName('String')[0].getAttribute('value');
            }
          }
        }
      }

      // Remove keys where external files not linked. It can be a link inside a file. Mainly added below check for
      // Assembly file.
      for (const key in linkedFiles) {
        if (linkedFiles[key] === '') {
          delete linkedFiles[key];
        }
      }

      return linkedFiles;
    }

    LoadDocumentXml ()
    {
        const excludedObjects = ['App::Plane', 'App::Origin', 'App::Line'];
        let documentXml = this.GetXMLContent ('Document.xml');
        if (documentXml === null) {
            return false;
        }
        this.documentXml = documentXml;

        this.properties = new PropertyGroup ('Properties');
        let documentElements = documentXml.getElementsByTagName ('Document');
        for (let documentElement of documentElements) {
            for (let childNode of documentElement.childNodes) {
                if (childNode.tagName === 'Properties') {
                    this.GetPropertiesFromElement (childNode, this.properties);
                }
            }
        }

        let objectsElements = documentXml.getElementsByTagName ('Objects');
        for (let objectsElement of objectsElements) {
            let objectElements = objectsElement.getElementsByTagName ('Object');
            for (let objectElement of objectElements) {
                let name = objectElement.getAttribute ('name');
                let type = objectElement.getAttribute ('type');
                // Check for BREP file with new naming first, then fallback to old naming for backward compatibility
                let fileName = `lens_${name}.brp`
                if (!this.HasFile(fileName)) {
                  fileName = `ondsel_${name}.brp` // backward compatibility for old files
                }
                // Hack for ObjectList view to avoid showing Origin, Plane, Datum and internal PartDesign modeling steps.
                if (
                  excludedObjects.includes(type) ||
                  type === 'App::Point' ||
                  type.startsWith('Sketcher::') ||
                  type.startsWith('Part::Datum') ||
                  (type.startsWith('PartDesign::') && type !== 'PartDesign::Body')
                ) {
                  continue;
                }
                if (!(this.IsSupportedType (type, name) || this.HasFile(fileName))) {
                    continue;
                }
                let object = new FreeCadObject (name, type);
                this.objectNames.push (name);
                this.objectData.set (name, object);
            }
        }

        let objectDataElements = documentXml.getElementsByTagName ('ObjectData');
        for (let objectDataElement of objectDataElements) {
            let objectElements = objectDataElement.getElementsByTagName ('Object');
            for (let objectElement of objectElements) {
                let name = objectElement.getAttribute ('name');
                this.ReadLinkStructure (name, objectElement);
                if (!this.objectData.has (name)) {
                    continue;
                }

                let object = this.objectData.get (name);
                object.properties = new PropertyGroup ('Properties');
                for (let childNode of objectElement.childNodes) {
                    if (childNode.tagName === 'Properties') {
                        this.GetPropertiesFromElement (childNode, object.properties);
                    }
                }

                let propertyElements = objectElement.getElementsByTagName ('Property');
                let hasShapePrp = false;
                for (let propertyElement of propertyElements) {
                    let propertyName = propertyElement.getAttribute ('name');
                    let propertyType = propertyElement.getAttribute ('type');
                    if (propertyName === 'Label') {
                        object.shapeName = this.GetFirstChildValue (propertyElement, 'String', 'value');
                    } else if (propertyName === 'Visibility') {
                        let isVisibleString = this.GetFirstChildValue (propertyElement, 'Bool', 'value');
                        object.isVisible = (isVisibleString === 'true');
                    } else if (propertyName === 'Visible') {
                      let isVisibleString = this.GetFirstChildValue(propertyElement, 'Bool', 'value');
                      object.isVisible = (isVisibleString === 'true');
                    } else if (propertyType === 'App::PropertyLinkList' && ['Group', 'Links', 'ElementList'].includes(propertyName)) {
                      const linkElements = propertyElement.getElementsByTagName ('Link');
                      if (object.type !== 'PartDesign::Body' && (linkElements.length > 0 || object.IsContainerObject())) {
                        object.isGroupContainer = true;
                        for (let linkElement of linkElements) {
                          let linkElementName = linkElement.getAttribute('value');
                          if (this.objectData.has(linkElementName)) {
                            const childObject = this.objectData.get(linkElementName);
                            if (!object.childs.includes(childObject)) {
                              object.childs.push(childObject);
                            }
                            childObject.parent = object;
                          }
                        }
                      }
                    } else if (['App::PropertyLink', 'App::PropertyXLink'].includes(propertyType) && ['LinkedObject', 'Base'].includes(propertyName)) {
                      let linkElementName = null;
                      let xLinkElement = propertyElement.getElementsByTagName('XLink')[0];
                      if (xLinkElement) {
                        linkElementName = xLinkElement.getAttribute('name');
                      }
                      let linkElement = propertyElement.getElementsByTagName('Link')[0];
                      if (!linkElementName && linkElement) {
                        linkElementName = linkElement.getAttribute('value');
                      }
                      if (linkElementName) {
                        object.linkedObjectName = linkElementName;
                        if (this.objectData.has(linkElementName)) {
                          this.objectData.get(linkElementName).inLinkCount += 1;
                        }
                      }
                    } else if (propertyName === 'Shape') {
                        let fileName = this.GetFirstChildValue (propertyElement, 'Part', 'file');
                        if (!this.HasFile (fileName)) {
                            continue;
                        }
                        let extension = GetFileExtension (fileName);
                        if (extension !== 'brp' && extension !== 'brep') {
                            continue;
                        }
                        object.fileName = fileName;
                        object.fileContent = this.files[fileName];
                        hasShapePrp = true;
                    } else if (propertyName === 'ImageFile') {
                      let fileName = this.GetFirstChildValue (propertyElement, 'FileIncluded', 'file');
                      if (!this.HasFile (fileName)) {
                        continue;
                      }
                      object.fileName = fileName;
                      object.fileContent = this.files[fileName];
                    } else if (propertyName === 'Tip' && propertyType === 'App::PropertyLink') {
                      let linkElement = propertyElement.getElementsByTagName('Link')[0];
                      if (linkElement) {
                        object.tipName = linkElement.getAttribute('value');
                      }
                    }
                }

                if (!hasShapePrp && !(object.IsContainerObject() && object.childs.length > 0)) {
                  // Check for BREP file with new naming first, then fallback to old naming for backward compatibility
                  let fileName = `lens_${name}.brp`
                  if (!this.HasFile (fileName)) {
                    fileName = `ondsel_${name}.brp` // backward compatibility for old files
                  }
                  if (!this.HasFile (fileName)) {
                      continue;
                  }
                  let extension = GetFileExtension (fileName);
                  if (extension !== 'brp' && extension !== 'brep') {
                      continue;
                  }
                  object.fileName = fileName;
                  object.fileContent = this.files[fileName];
                }

                let linkElements = objectElement.getElementsByTagName ('Link');
                for (let linkElement of linkElements) {
                    let linkedName = linkElement.getAttribute ('value');
                    if (this.objectData.has (linkedName)) {
                        let linkedObject = this.objectData.get (linkedName);
                        linkedObject.inLinkCount += 1;
                    }
                }
                let xLinkElements = objectElement.getElementsByTagName ('XLink');
                for (let xLinkElement of xLinkElements) {
                    let linkedName = xLinkElement.getAttribute ('name');
                    if (linkedName && this.objectData.has (linkedName)) {
                        let linkedObject = this.objectData.get (linkedName);
                        linkedObject.inLinkCount += 1;
                    }
                }
            }
        }

        return true;
    }

    ReadLinkStructure (name, objectElement)
    {
        let propertyElements = objectElement.getElementsByTagName ('Property');
        for (let propertyElement of propertyElements) {
            let propertyName = propertyElement.getAttribute ('name');
            let propertyType = propertyElement.getAttribute ('type');
            if (propertyName === 'LinkedObject' && propertyType === 'App::PropertyXLink') {
                let file = this.GetFirstChildValue (propertyElement, 'XLink', 'file');
                let target = this.GetFirstChildValue (propertyElement, 'XLink', 'name');
                if (target && !file) {
                    this.linkTargets.set (name, target);
                }
            } else if (propertyName === 'Group' && propertyType === 'App::PropertyLinkList') {
                let members = [];
                for (let linkElement of propertyElement.getElementsByTagName ('Link')) {
                    members.push (linkElement.getAttribute ('value'));
                }
                this.groups.set (name, members);
            }
        }
    }

    ReadAppearance (viewProviderElement)
    {
        let faceColors = [];
        let propertyElements = viewProviderElement.getElementsByTagName ('Property');
        for (let propertyElement of propertyElements) {
            let propertyName = propertyElement.getAttribute ('name');
            if (propertyName === 'ShapeAppearance') {
                let file = this.GetFirstChildValue (propertyElement, 'MaterialList', 'file');
                if (!file || !this.HasFile (file)) {
                    continue;
                }
                faceColors = readShapeAppearance (this.files[file]).map (material => ({
                    color : new THREE.Color().setRGB(...intToRgba(material.diffuseColor).slice(0, 3), THREE.SRGBColorSpace),
                    transparency : material.transparency
                }));
            } else if (propertyName === 'DiffuseColor' && faceColors.length === 0) {
                let file = this.GetFirstChildValue (propertyElement, 'ColorList', 'file');
                if (!file || !this.HasFile (file)) {
                    continue;
                }
                faceColors = readColorList (this.files[file]).map (packed => ({
                    color : new THREE.Color().setRGB(...intToRgba(packed).slice(0, 3), THREE.SRGBColorSpace),
                    transparency : 0
                }));
            }
        }
        return faceColors;
    }

    ResolveLinkTargets (name, seen)
    {
        if (seen.has (name)) {
            return [];
        }
        seen.add (name);
        if (this.linkTargets.has (name)) {
            return this.ResolveLinkTargets (this.linkTargets.get (name), seen);
        }
        if (this.groups.has (name)) {
            let targets = [];
            for (let member of this.groups.get (name)) {
                targets.push (...this.ResolveLinkTargets (member, seen));
            }
            return targets;
        }
        return [name];
    }

    ResolveAppearance (name)
    {
        let own = this.appearances.get (name);
        if (own) {
            return own;
        }
        if (!this.linkTargets.has (name) && !this.groups.has (name)) {
            return null;
        }
        let faceColors = [];
        for (let target of this.ResolveLinkTargets (name, new Set ())) {
            let list = this.appearances.get (target);
            if (!list) {
                return null;
            }
            if (list.length === 1 && faceColors.length + list.length > 1) {
                // one-entry member cannot be expanded without its face count
                return [list[0]];
            }
            faceColors.push (...list);
        }
        return faceColors.length > 0 ? faceColors : null;
    }

    LoadGuiDocumentXml ()
    {
        let documentXml = this.GetXMLContent ('GuiDocument.xml');
        if (documentXml === null) {
            return false;
        }

        const parseAppearanceFromVp = (viewProviderElement, target) => {
            let propertyElements = viewProviderElement.getElementsByTagName ('Property');
            for (let propertyElement of propertyElements) {
                let propertyName = propertyElement.getAttribute ('name');
                if (propertyName === 'ShapeColor') {
                    let colorString = this.GetFirstChildValue (propertyElement, 'PropertyColor', 'value');
                    if (colorString) {
                        let colorInt = parseInt (colorString, 10);
                        target.shapeColor = new THREE.Color().setRGB(...intToRgba(colorInt).slice(0, 3), THREE.SRGBColorSpace);
                    }
                } else if (propertyName === 'Transparency') {
                    let transVal = this.GetFirstChildValue (propertyElement, 'Integer', 'value');
                    if (!transVal) {
                        transVal = this.GetFirstChildValue (propertyElement, 'Float', 'value');
                    }
                    if (!transVal) {
                        transVal = this.GetFirstChildValue (propertyElement, 'PropertyPercent', 'value');
                    }
                    if (transVal !== null) {
                        const transPercent = parseFloat (transVal);
                        if (!isNaN (transPercent) && transPercent > 0) {
                            target.transparency = Math.max (0, Math.min (1, transPercent / 100.0));
                        }
                    }
                } else if (propertyName === 'ShapeAppearance') {
                    let file = this.GetFirstChildValue (propertyElement, 'MaterialList', 'file');
                    const shapeAppearanceBuffer = this.files[file];
                    if (shapeAppearanceBuffer) {
                        const materialList = readShapeAppearance (shapeAppearanceBuffer);
                        if (materialList.length > 0) {
                            target.materialList = materialList;
                            if (materialList[0].diffuseRgb) {
                                target.shapeAppearanceColor = new THREE.Color().setRGB(...materialList[0].diffuseRgb, THREE.SRGBColorSpace);
                            }
                            if (materialList[0].transparency > 0 && target.transparency === 0) {
                                target.transparency = materialList[0].transparency;
                            }
                        }
                    }
                } else if (propertyName === 'ShapeMaterial') {
                    let colorString = this.GetFirstChildValue (propertyElement, 'PropertyMaterial', 'diffuseColor');
                    if (colorString) {
                        const colorInt = parseInt (colorString, 10);
                        target.shapeMaterialColor = new THREE.Color().setRGB(...intToRgba(colorInt).slice(0, 3), THREE.SRGBColorSpace);
                    }
                    let transString = this.GetFirstChildValue (propertyElement, 'PropertyMaterial', 'transparency');
                    if (transString && target.transparency === 0) {
                        const transVal = parseFloat (transString);
                        if (!isNaN (transVal) && transVal > 0) {
                            target.transparency = Math.max (0, Math.min (1, transVal));
                        }
                    }
                }
            }
        };

        let viewProviderElements = documentXml.getElementsByTagName ('ViewProvider');
        const vpByName = new Map();
        for (let vp of viewProviderElements) {
            const vpName = vp.getAttribute('name');
            if (vpName) vpByName.set(vpName, vp);
        }

        for (let viewProviderElement of viewProviderElements) {
            let name = viewProviderElement.getAttribute ('name');
            if (name === null) {
                continue;
            }
            let faceColors = this.ReadAppearance (viewProviderElement);
            if (faceColors.length > 0) {
                this.appearances.set (name, faceColors);
            }
        }

        for (let viewProviderElement of viewProviderElements) {
            let name = viewProviderElement.getAttribute ('name');
            if (!this.objectData.has (name)) {
                continue;
            }

            let object = this.objectData.get (name);
            let displayModeBody = 0; // 0 = 'Through' (renders Tip feature appearance), 1 = 'Tip' (renders Body appearance)
            let propertyElements = viewProviderElement.getElementsByTagName ('Property');
            for (let propertyElement of propertyElements) {
                let propertyName = propertyElement.getAttribute ('name');
                if (propertyName === 'Visibility') {
                    let isVisibleString = this.GetFirstChildValue (propertyElement, 'Bool', 'value');
                    object.isVisible = (isVisibleString === 'true');
                } else if (propertyName === 'OverrideMaterial') {
                    let overrideString = this.GetFirstChildValue (propertyElement, 'Bool', 'value');
                    object.overrideMaterial = (overrideString === 'true');
                } else if (propertyName === 'DisplayModeBody') {
                    let modeVal = this.GetFirstChildValue (propertyElement, 'Integer', 'value');
                    if (modeVal !== null) {
                        const parsed = parseInt (modeVal, 10);
                        if (!isNaN (parsed)) displayModeBody = parsed;
                    }
                }
            }

            // Parse object's own appearance first
            parseAppearanceFromVp(viewProviderElement, object);

            // In FreeCAD PartDesign, when DisplayModeBody == 'Through' (0), the 3D view renders
            // the Tip feature's ViewProvider (e.g., Pad/Pocket/Groove/Mirrored), where FreeCAD stores
            // feature/per-face colors while Body keeps the default grey.
            if (object.type === 'PartDesign::Body' && displayModeBody === 0 && object.tipName && vpByName.has(object.tipName)) {
                const tipAppearance = {
                    shapeColor: null,
                    shapeAppearanceColor: null,
                    shapeMaterialColor: null,
                    materialList: null,
                    transparency: 0
                };
                parseAppearanceFromVp(vpByName.get(object.tipName), tipAppearance);
                if (tipAppearance.materialList && tipAppearance.materialList.length > 0) {
                    object.materialList = tipAppearance.materialList;
                }
                if (tipAppearance.shapeAppearanceColor) {
                    object.shapeAppearanceColor = tipAppearance.shapeAppearanceColor;
                }
                if (tipAppearance.shapeColor) {
                    object.shapeColor = tipAppearance.shapeColor;
                }
                if (tipAppearance.shapeMaterialColor) {
                    object.shapeMaterialColor = tipAppearance.shapeMaterialColor;
                }
                if (tipAppearance.transparency > 0) {
                    object.transparency = tipAppearance.transparency;
                }
            }

            // Determine final object.color with proper FreeCAD precedence:
            // 1. ShapeAppearance (FreeCAD version 3 format)
            // 2. ShapeColor
            // 3. ShapeMaterial (for links, only if OverrideMaterial is true)
            if (object.shapeAppearanceColor) {
                object.color = object.shapeAppearanceColor;
            } else if (object.shapeColor) {
                object.color = object.shapeColor;
            } else if (object.shapeMaterialColor) {
                if (!object.IsLinkObject() || object.overrideMaterial) {
                    object.color = object.shapeMaterialColor;
                }
            }
        }

        for (let [name, object] of this.objectData) {
            let appearance = this.ResolveAppearance (name);
            if (appearance === null) {
                continue;
            }
            object.faceColors = appearance.length > 1 ? appearance : null;
            if (object.color === null) {
                object.color = appearance[0].color;
            }
        }

        return true;
    }

    GetPropertiesFromElement (propertiesElement, propertyGroup)
    {
        let propertyElements = propertiesElement.getElementsByTagName ('Property');
        for (let propertyElement of propertyElements) {
            let propertyName = propertyElement.getAttribute ('name');
            let propertyType = propertyElement.getAttribute ('type');

            let property = null;
            if (propertyType === 'App::PropertyBool') {
                let propertyValue = this.GetFirstChildValue (propertyElement, 'String', 'bool');
                if (propertyValue !== null && propertyValue.length > 0) {
                    property = new Property (PropertyType.Boolean, propertyName, propertyValue === 'true');
                }
            } else if (propertyType === 'App::PropertyAngle') {
                let propertyValue = this.GetFirstChildValue (propertyElement, 'Float', 'value');
                if (propertyValue !== null && propertyValue.length > 0) {
                    property = new Property (PropertyType.Angle, propertyName, parseInt (propertyValue));
                }
            } else if (propertyType === 'App::PropertyInteger') {
                let propertyValue = this.GetFirstChildValue (propertyElement, 'Integer', 'value');
                if (propertyValue !== null && propertyValue.length > 0) {
                    property = new Property (PropertyType.Integer, propertyName, parseInt (propertyValue));
                }
            } else if (propertyType === 'App::PropertyString') {
                let propertyValue = this.GetFirstChildValue (propertyElement, 'String', 'value');
                if (propertyValue !== null && propertyValue.length > 0) {
                    property = new Property (PropertyType.Text, propertyName, propertyValue);
                }
            } else if (propertyType === 'App::PropertyUUID') {
                let propertyValue = this.GetFirstChildValue (propertyElement, 'Uuid', 'value');
                if (propertyValue !== null && propertyValue.length > 0) {
                    property = new Property (PropertyType.Text, propertyName, propertyValue);
                }
            } else if (propertyType === 'App::PropertyFloat' || propertyType === 'App::PropertyLength' || propertyType === 'App::PropertyDistance' || propertyType === 'App::PropertyArea' || propertyType === 'App::PropertyVolume') {
                let propertyValue = this.GetFirstChildValue (propertyElement, 'Float', 'value');
                if (propertyValue !== null && propertyValue.length > 0) {
                    property = new Property (PropertyType.Number, propertyName, parseFloat (propertyValue));
                }
            } else if (propertyType === 'App::PropertyPlacement') {
              const propertyValueAngle = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'A');
              const propertyValueXAxis = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Ox');
              const propertyValueYAxis = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Oy');
              const propertyValueZAxis = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Oz');
              const propertyValuePx = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Px');
              const propertyValuePy = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Py');
              const propertyValuePz = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Pz');
              const propertyValueQ0 = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Q0');
              const propertyValueQ1 = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Q1');
              const propertyValueQ2 = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Q2');
              const propertyValueQ3 = this.GetFirstChildValue (propertyElement, 'PropertyPlacement', 'Q3');

              const quat = (propertyValueQ0 !== null && propertyValueQ1 !== null && propertyValueQ2 !== null && propertyValueQ3 !== null)
                ? [parseFloat(propertyValueQ0), parseFloat(propertyValueQ1), parseFloat(propertyValueQ2), parseFloat(propertyValueQ3)]
                : null;

              property = new Property (PropertyType.Placement, propertyName, [
                parseFloat(propertyValueXAxis || 0),
                parseFloat(propertyValueYAxis || 0),
                parseFloat(propertyValueZAxis || 0),
                parseFloat(propertyValueAngle || 0),
                [parseFloat(propertyValuePx || 0), parseFloat(propertyValuePy || 0), parseFloat(propertyValuePz || 0)],
                quat
              ]);
            }
            if (property !== null) {
                propertyGroup.AddProperty (property);
            }
        }
    }

    GetXMLContent (xmlFileName)
    {
        if (!this.HasFile (xmlFileName)) {
            return null;
        }

        let xmlParser = new DOMParser ();
        let xmlString = ArrayBufferToUtf8String (this.files[xmlFileName]);
        return xmlParser.parseFromString (xmlString, 'text/xml');
    }

    GetFirstChildValue (element, childTagName, childAttribute)
    {
        let childObjects = element.getElementsByTagName (childTagName);
        if (childObjects.length === 0) {
            return null;
        }
        return childObjects[0].getAttribute (childAttribute);
    }

    GetPropertyBagObject() {
        for (let [key, value] of this.objectData) {
            if (key === 'PropertyBag') return value
        }
        return null;
    }
}

export class ImporterFcstd
{
    constructor ()
    {
        this.model = new Model ();
        this.worker = null;
        this.workers = [];
        this.document = null;
        this.objects = [];
        this.telemetry = null;
    }

    SetError(error) {
        console.log(error);
    }

    CanImportExtension (extension)
    {
        return extension.toUpperCase() === 'FCSTD';
    }

    GetUpDirection ()
    {
        // return Direction.Z;
    }

    ClearContent ()
    {
        if (this.worker !== null) {
            this.worker.terminate ();
            this.worker = null;
        }
        if (this.workers && this.workers.length > 0) {
            this.workers.forEach (w => w.terminate ());
            this.workers = [];
        }
        if (this.telemetry) {
            this.telemetry.cancel();
            this.telemetry = null;
        }
        this.document = null;
    }

    ResetContent ()
    {
        this.model = new Model ();
        this.objects = [];
        if (this.worker !== null) {
            this.worker.terminate ();
            this.worker = null;
        }
        if (this.workers && this.workers.length > 0) {
            this.workers.forEach (w => w.terminate ());
            this.workers = [];
        }
        if (this.telemetry) {
            this.telemetry.cancel();
            this.telemetry = null;
        }
        this.document = new FreeCadDocument ();
    }

    LoadFile(fileUrl, callback, onProgress = null) {
        this.file = fileUrl;
        this.ResetContent();
        const telemetry = createLoadTelemetry({ fileUrl, format: 'FCStd' }, onProgress);
        this.telemetry = telemetry;
        telemetry.markFetchStart();
        fetch(fileUrl)
            .then(async response => {
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status} while downloading FCStd`);
                }
                const buffer = await response.arrayBuffer();
                telemetry.markFetchDone(buffer.byteLength);
                const fileBuffer = new Uint8Array(buffer);
                this.ImportContent(fileBuffer, callback, telemetry);
            })
            .catch(err => {
                console.error('[ImporterFcstd] LoadFile failed:', err);
                telemetry.markError('fetch', err);
                callback(this.model);
            });
    }

    ImportContent (fileContent, onFinish, telemetry = null)
    {
        let result;
        try {
            result = this.document.Init (fileContent);
        } catch (err) {
            console.error('[ImporterFcstd] Document.Init failed:', err);
            if (telemetry) telemetry.markError('unzip', err);
            onFinish (this.model);
            return;
        }
        if (result === DocumentInitResult.NoDocumentXml) {
            this.SetError ('No Document.xml found.');
            if (telemetry) telemetry.markError('parse', new Error('No Document.xml found'));
            onFinish (this.model);
            return;
        }

        if (this.document.properties !== null && this.document.properties.PropertyCount () > 0) {
            this.model.AddPropertyGroup (this.document.properties);
        }

        this.model.propertyBagObject = this.document.GetPropertyBagObject();
        this.ConvertObjects (this.document, onFinish, telemetry);
    }

    ConvertObjects (document, onFinish, telemetry = null)
    {
        let objects = document.GetObjectListToConvert ();
        if (telemetry) telemetry.markUnzipDone(objects.length);
        const imageObjects = [];
        for (const [, object] of document.objectData) {
          if (object.type === 'Image::ImagePlane') {
            imageObjects.push(object);
          }
        }
        if (objects.length === 0 && imageObjects.length === 0) {
          this.SetError ('No importable object found.');
          onFinish (this.model);
          return;
        }

        // Load and add PNG image as a plane in the scene
        const textureLoader = new THREE.TextureLoader();
        const imagePromises = imageObjects.map((object) => new Promise((resolve) => {
          const blob = new Blob([object.fileContent], { type: 'image/png' });
          const imageUrl = URL.createObjectURL(blob);
          textureLoader.load(
            imageUrl,
            (texture) => {
              URL.revokeObjectURL(imageUrl);
              const object3d = new ModelObject3D();
              this.AssignDataToModelObject(object, object3d);
              object3d.SetType(ModelObjectType.Image);

              if (object.properties !== null) {
                const xSize = object.properties.GetPropertyByName('XSize')?.value || 0;
                const ySize = object.properties.GetPropertyByName('YSize')?.value || 0;
                const planeGeometry = new THREE.PlaneGeometry(xSize, ySize);
                const planeMaterial = new THREE.MeshBasicMaterial({
                  map: texture,
                  transparent: true,
                  side: THREE.DoubleSide,
                  color: object.GetColor()
                });
                const planeMesh = new THREE.Mesh(planeGeometry, planeMaterial);
                const placementPrp = object.properties.GetPropertyByName('Placement');
                if (placementPrp) {
                  const axis = new THREE.Vector3(placementPrp.value[0], placementPrp.value[1], placementPrp.value[2]);
                  axis.normalize();
                  planeMesh.rotateOnAxis(axis, placementPrp.value[3]);
                  planeMesh.position.set(...placementPrp.value[4]);
                }
                let mainObject = new THREE.Object3D();
                mainObject.add(planeMesh);
                object3d.SetObject3d(mainObject);
                this.model.AddObject(object3d);
              }
              resolve();
            },
            undefined,
            () => {
              URL.revokeObjectURL(imageUrl);
              resolve();
            }
          );
        }));

        const freeCadToModelObject = new Map();
        const totalObjects = objects.length;
        let convertedCount = 0;

        const getParamsForObject = (obj) => {
            const bytes = obj.fileContent ? obj.fileContent.byteLength : 0;
            if (bytes > 6 * 1024 * 1024) {
                return {
                    linearDeflectionType: 'bounding_box_ratio',
                    linearDeflection: 0.0035,
                    angularDeflection: 0.55
                };
            }
            if (bytes > 2 * 1024 * 1024) {
                return {
                    linearDeflectionType: 'bounding_box_ratio',
                    linearDeflection: 0.002,
                    angularDeflection: 0.42
                };
            }
            return {
                linearDeflectionType: 'absolute_value',
                linearDeflection: 0.1,
                angularDeflection: 0.3
            };
        };
        const getFallbackParamsForObject = (obj) => {
            const bytes = obj.fileContent ? obj.fileContent.byteLength : 0;
            if (bytes > 2 * 1024 * 1024) {
                return null;
            }
            return {
                linearDeflectionType: 'absolute_value',
                linearDeflection: 0.05,
                angularDeflection: 0.2
            };
        };

        const applyPlacementToObject = (object3d, placementPrp) => {
          if (!placementPrp || !placementPrp.value) return;
          const [ox, oy, oz, angle, pos, quat] = placementPrp.value;
          if (quat && quat.length === 4) {
            const q = new THREE.Quaternion(quat[0], quat[1], quat[2], quat[3]);
            if (q.lengthSq() > 0) {
              object3d.quaternion.copy(q);
            }
          } else if (angle !== 0 && (ox !== 0 || oy !== 0 || oz !== 0)) {
            const axis = new THREE.Vector3(ox, oy, oz);
            if (axis.lengthSq() > 0) {
              axis.normalize();
              object3d.rotateOnAxis(axis, angle);
            }
          }
          if (Array.isArray(pos)) {
            const [px, py, pz] = pos;
            if (px !== 0 || py !== 0 || pz !== 0) {
              object3d.position.set(px, py, pz);
            }
          }
        };

        const isBimOrGroupContainer = (object) => {
          return object.type === 'App::GeometryPython' ||
                 object.type === 'App::DocumentObjectGroup' ||
                 object.type.startsWith('Arch::') ||
                 object.type.startsWith('BIM::');
        };

        const finishConversion = () => {
          try {
            // Container and Assembly object creation
            for (let [objectName, object] of document.objectData) {
              if (object.IsContainerObject()) {
                const object3d = new ModelObject3D();
                this.AssignDataToModelObject(object, object3d);

                object3d.SetType(object.IsAssemblyObject() ? ModelObjectType.Assembly : ModelObjectType.Group);
                const group = new THREE.Group();

                // Only apply placement to assemblies and mechanical parts.
                // BIM/Arch spatial containers (BuildingPart, Site, DocumentObjectGroup)
                // hold child shapes whose BRep geometry is already in global/world coordinates.
                if (object.properties !== null && !isBimOrGroupContainer(object)) {
                  const placementPrp = object.properties.GetPropertyByName('Placement');
                  applyPlacementToObject(group, placementPrp);
                }
                object3d.SetObject3d(group);
                this.model.AddObject(object3d);
                freeCadToModelObject.set(object.name, object3d);
              }
            }

            // App::Link object creation (instance mesh and apply link placement)
            const resolveLinkTarget = (targetName, depth = 0) => {
              if (!targetName || depth > 10) return null;
              const targetObj = document.objectData.get(targetName);
              if (targetObj && targetObj.IsLinkObject() && targetObj.linkedObjectName) {
                return resolveLinkTarget(targetObj.linkedObjectName, depth + 1);
              }
              return freeCadToModelObject.get(targetName);
            };

            for (let [objectName, object] of document.objectData) {
              if (object.IsLinkObject()) {
                const linkModelObj = new ModelObject3D();
                this.AssignDataToModelObject(object, linkModelObj);
                linkModelObj.SetType(ModelObjectType.Link);

                const linkGroup = new THREE.Group();
                const targetModelObj = resolveLinkTarget(object.linkedObjectName);

                let effectiveColor = null;
                if (object.overrideMaterial && object.color) {
                  effectiveColor = object.color;
                }

                if (effectiveColor) {
                  linkModelObj.SetColor(effectiveColor);
                } else if (targetModelObj && targetModelObj.GetColor) {
                  linkModelObj.SetColor(targetModelObj.GetColor());
                }

                if (targetModelObj && targetModelObj.GetObject3d()) {
                  const target3d = targetModelObj.GetObject3d();
                  target3d.traverse(child => {
                    if (child.isMesh) {
                      let clonedMat = child.material;
                      if (child.material) {
                        if (Array.isArray(child.material)) {
                          clonedMat = child.material.map(m => m.clone());
                          if (effectiveColor) {
                            clonedMat.forEach(m => m.color.copy(effectiveColor));
                          }
                        } else {
                          clonedMat = child.material.clone();
                          if (effectiveColor) {
                            clonedMat.color.copy(effectiveColor);
                          }
                        }
                      }
                      // Construct Mesh directly instead of child.clone(): Three.js Object3D.copy()
                      // runs JSON.parse(JSON.stringify(userData)), which crashes on circular userData.modelObject.
                      const clonedMesh = new THREE.Mesh(child.geometry, clonedMat);
                      clonedMesh.name = child.name;
                      clonedMesh.position.copy(child.position);
                      clonedMesh.quaternion.copy(child.quaternion);
                      clonedMesh.scale.copy(child.scale);
                      clonedMesh.visible = child.visible;
                      linkGroup.add(clonedMesh);
                      linkModelObj.AddMesh(clonedMesh);
                    }
                  });
                }

                if (object.properties !== null) {
                  const placementPrp = object.properties.GetPropertyByName('Placement') || object.properties.GetPropertyByName('LinkPlacement');
                  applyPlacementToObject(linkGroup, placementPrp);
                }

                linkModelObj.SetObject3d(linkGroup);
                this.model.AddObject(linkModelObj);
                freeCadToModelObject.set(object.name, linkModelObj);
              }
            }

            // Establish parent-child hierarchy for all containers
            for (let [objectName, object] of document.objectData) {
              if (object.IsContainerObject() && object.childs.length > 0) {
                const parentModelObj = freeCadToModelObject.get(object.name);
                if (!parentModelObj) continue;
                const parentGroup = parentModelObj.GetObject3d();

                for (let child of object.childs) {
                  const childModelObj = freeCadToModelObject.get(child.name);
                  if (childModelObj && childModelObj.parent === null) {
                    parentGroup.add(childModelObj.GetObject3d());
                    childModelObj.SetParent(parentModelObj);
                    parentModelObj.AddChildren(childModelObj);
                  }
                }
              }
            }

            // If an Assembly is present, automatically hide pure CAD definition groups so
            // unpositioned source shapes don't overlap the assembled model at the origin.
            const hasAssembly = Array.from(document.objectData.values()).some(o => o.IsAssemblyObject());
            if (hasAssembly) {
              for (let [objectName, object] of document.objectData) {
                if (object.IsContainerObject() && !object.IsAssemblyObject() && object.childs.length > 0) {
                  const allChildrenLinked = object.childs.every(c => c.inLinkCount > 0);
                  if (allChildrenLinked) {
                    const containerModelObj = freeCadToModelObject.get(object.name);
                    if (containerModelObj) {
                      containerModelObj.ToggleVisibility(false);
                    }
                  }
                }
              }
            }

            const isInsideCompound = (object) => {
              let cur = object.parent;
              while (cur) {
                if (cur.type && (cur.type.startsWith('Part::Compound') || cur.type === 'Part::Compound2' || cur.type === 'Part::CompoundFilter')) {
                  return true;
                }
                cur = cur.parent;
              }
              return false;
            };

            // Apply initial visibility from GuiDocument.xml to containers and objects
            for (let [objectName, object] of document.objectData) {
              // Shapes inside a Part::Compound in FreeCAD always have isVisible=false in XML
              // because their visibility is inherited from the parent compound.
              if (isInsideCompound(object)) {
                continue;
              }
              if (!object.isVisible) {
                const modelObj = freeCadToModelObject.get(objectName);
                if (modelObj) {
                  modelObj.ToggleVisibility(false);
                }
              }
            }
            Promise.all(imagePromises).then(() => {
              // Free unzipped .FCStd binary buffers (often 100+ MB of raw .brp data) while preserving LinkedFiles()
              try {
                if (this.document) {
                  this.document.files = {};
                  if (this.document.objectData) {
                    for (const fcObj of this.document.objectData.values()) {
                      if (fcObj) fcObj.fileContent = null;
                    }
                  }
                }
              } catch (_) {}
              if (telemetry) telemetry.markComplete({ meshesBuilt: freeCadToModelObject.size });
              try {
                onFinish(this.model);
              } catch (finishErr) {
                console.error('[ImporterFcstd] Error in onFinish callback:', finishErr);
                if (telemetry) telemetry.markError('render', finishErr);
              }
            });
          } catch (err) {
            console.error('[ImporterFcstd] Error in finishConversion:', err);
            if (telemetry) telemetry.markError('finish', err);
            onFinish(this.model);
          }
        };

        if (totalObjects === 0) {
            finishConversion();
            return;
        }

        // Parallel Web Worker pool with RAM-safe concurrency, per-object timeout,
        // and automatic worker respawn on WASM crash/OOM so loading never deadlocks.
        if (typeof Worker !== 'undefined') {
            const totalBrepBytes = objects.reduce((acc, o) => acc + (o.fileContent ? o.fileContent.byteLength : 0), 0);
            const maxBrepBytes = objects.reduce((acc, o) => Math.max(acc, o.fileContent ? o.fileContent.byteLength : 0), 0);
            const isHeavyModel = maxBrepBytes > 10 * 1024 * 1024 || totalBrepBytes > 40 * 1024 * 1024;
            const lowMemDevice = typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 4;
            const maxWorkers = isHeavyModel ? (lowMemDevice ? 1 : 2) : (lowMemDevice ? 2 : 4);
            const poolSize = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, maxWorkers, totalObjects));
            if (telemetry) telemetry.markPoolStarted(poolSize, totalObjects);

            this.workers = [];
            let nextIndex = 0;
            let finished = false;
            const completedIds = new Set();

            const checkAllDone = () => {
                if (finished) return true;
                if (convertedCount >= totalObjects) {
                    finished = true;
                    this.workers.forEach(w => {
                        try { w.terminate(); } catch (e) {}
                    });
                    this.workers = [];
                    finishConversion();
                    return true;
                }
                return false;
            };

            const spawnWorker = () => {
                let worker;
                try {
                    worker = new Worker('/occt-import-js/dist/occt-import-js-worker.js');
                } catch (e) {
                    console.warn('[ImporterFcstd] Worker creation failed:', e);
                    return null;
                }

                let activeJob = null;

                const clearJobTimer = () => {
                    if (activeJob && activeJob.timer) {
                        clearTimeout(activeJob.timer);
                        activeJob.timer = null;
                    }
                };

                const replaceDeadWorker = () => {
                    try { worker.terminate(); } catch (e) {}
                    const idx = this.workers.indexOf(worker);
                    if (idx > -1) this.workers.splice(idx, 1);
                    if (!finished && nextIndex < totalObjects) {
                        const fresh = spawnWorker();
                        if (fresh) {
                            this.workers.push(fresh);
                            fresh._sendNext();
                        }
                    }
                };

                const finishCurrentJob = (status, result = null, errorMsg = null) => {
                    if (!activeJob) return;
                    clearJobTimer();
                    const job = activeJob;
                    activeJob = null;

                    if (completedIds.has(job.id)) return;
                    completedIds.add(job.id);

                    const durationMs = performance.now() - job.startedAt;
                    if (status === 'ok' && result && result.meshes) {
                        try {
                            const object3d = this.OnFileConverted(job.obj, result, null);
                            if (object3d) {
                                freeCadToModelObject.set(job.obj.name, object3d);
                            }
                        } catch (e) {
                            console.error('[ImporterFcstd] Error in OnFileConverted for', job.obj.name, e);
                            status = 'error';
                            errorMsg = e.message || String(e);
                        }
                    }

                    if (telemetry) {
                        telemetry.markObjectDone(job.id, job.obj.name, durationMs, status, errorMsg);
                    }
                    convertedCount++;
                    checkAllDone();
                };

                worker._sendNext = () => {
                    if (finished) return;
                    if (nextIndex >= totalObjects) return;

                    const currentIndex = nextIndex++;
                    const obj = objects[currentIndex];
                    const bytes = obj.fileContent ? obj.fileContent.byteLength : 0;
                    const objParams = getParamsForObject(obj);
                    const objFallback = getFallbackParamsForObject(obj);
                    const skipCull = bytes > 5 * 1024 * 1024;
                    const timeoutMs = bytes > 8 * 1024 * 1024 ? 60000 : 30000;

                    activeJob = {
                        id: currentIndex,
                        obj,
                        startedAt: performance.now(),
                        timer: setTimeout(() => {
                            console.warn(`[ImporterFcstd] Worker timeout (${timeoutMs}ms) on ${obj.name} (${(bytes / 1048576).toFixed(2)} MB)`);
                            finishCurrentJob('timeout', null, `timeout ${timeoutMs}ms`);
                            replaceDeadWorker();
                        }, timeoutMs),
                    };

                    if (telemetry) {
                        telemetry.markObjectStart(currentIndex, obj.name, bytes);
                    }

                    try {
                        worker.postMessage({
                            id: currentIndex,
                            format: 'brep',
                            buffer: obj.fileContent,
                            params: objParams,
                            fallbackParams: objFallback,
                            skipCull
                        });
                    } catch (postErr) {
                        console.error('[ImporterFcstd] postMessage failed for', obj.name, postErr);
                        finishCurrentJob('error', null, postErr.message || String(postErr));
                        replaceDeadWorker();
                    }
                };

                worker.onmessage = (ev) => {
                    if (finished) return;
                    const { result, error } = ev.data || {};
                    if (error) {
                        console.warn('[ImporterFcstd] Worker reported error:', error);
                        finishCurrentJob('error', null, error);
                        replaceDeadWorker();
                        return;
                    }
                    finishCurrentJob('ok', result, null);
                    if (!finished) {
                        worker._sendNext();
                    }
                };

                worker.onerror = (err) => {
                    const msg = err && err.message ? err.message : 'Worker crashed (possible WASM OOM)';
                    console.error('[ImporterFcstd] Worker error:', msg, err);
                    finishCurrentJob('error', null, msg);
                    replaceDeadWorker();
                };

                return worker;
            };

            for (let i = 0; i < poolSize; i++) {
                const w = spawnWorker();
                if (!w) break;
                this.workers.push(w);
                w._sendNext();
            }

            if (this.workers.length > 0) {
                return;
            }
        }

        // Fallback: asynchronous chunked main thread processing with event loop yielding
        occtimportjs().then(async occt => {
            for (let i = 0; i < objects.length; i++) {
                const obj = objects[i];
                const objParams = getParamsForObject(obj);
                const objFallback = getFallbackParamsForObject(obj);
                let result = occt.ReadBrepFile(obj.fileContent, objParams);
                if (!result || !result.meshes || result.meshes.length === 0) {
                    result = occt.ReadBrepFile(obj.fileContent, null);
                } else {
                    const hasMissingFaces = result.meshes.some(m =>
                        m.brep_faces && m.brep_faces.some(f => f.last < f.first)
                    );
                    if (hasMissingFaces) {
                        const fallbackResult = occt.ReadBrepFile(obj.fileContent, objFallback);
                        if (fallbackResult && fallbackResult.meshes && fallbackResult.meshes.length > 0) {
                            result = fallbackResult;
                        }
                    }
                }

                if (result && result.meshes) {
                    const object3d = this.OnFileConverted(obj, result, null);
                    if (object3d) {
                        freeCadToModelObject.set(obj.name, object3d);
                    }
                }

                // Yield to the browser event loop every 5 objects to keep UI alive
                if (i % 5 === 0) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }

            finishConversion();
        });
    }

    OnFileConverted (object, resultContent, colorToMaterial)
    {
        if (!resultContent.success || resultContent.meshes.length === 0) {
            return;
        }

        let object3d = new ModelObject3D ();

        this.AssignDataToModelObject(object, object3d);

        object3d.SetType(ModelObjectType.Shape);

        // Per-object material cache to avoid creating redundant duplicate materials while preventing cross-object mutation
        const objectMaterialCache = new Map();
        const getOrCreateMaterial = (r, g, b, transparency = 0, shininess = 0.2, specularRgb = null) => {
            const isTransparent = transparency > 0.005;
            const opacity = isTransparent ? Math.max(0.05, 1.0 - transparency) : 1.0;
            const rKey = Math.round(r * 255);
            const gKey = Math.round(g * 255);
            const bKey = Math.round(b * 255);
            const opKey = Math.round(opacity * 100);
            const shinKey = Math.round(shininess * 100);
            const key = `${rKey}_${gKey}_${bKey}_${opKey}_${shinKey}`;

            if (objectMaterialCache.has(key)) {
                return objectMaterialCache.get(key);
            }

            const matParams = {
                color: new THREE.Color(r, g, b),
                transparent: isTransparent,
                opacity: opacity,
                side: isTransparent ? THREE.DoubleSide : THREE.FrontSide,
                depthWrite: !isTransparent,
            };

            if (isTransparent) {
                // Architectural glass styling: high specular gloss, subtle highlight, double-sided
                matParams.shininess = 90;
                matParams.specular = new THREE.Color(0.8, 0.8, 0.8);
            } else {
                matParams.shininess = Math.max(10, Math.min(100, (shininess || 0.2) * 100));
                if (specularRgb && (specularRgb[0] > 0 || specularRgb[1] > 0 || specularRgb[2] > 0)) {
                    matParams.specular = new THREE.Color(specularRgb[0], specularRgb[1], specularRgb[2]);
                }
            }

            const mat = new THREE.MeshPhongMaterial(matParams);
            objectMaterialCache.set(key, mat);
            return mat;
        };

        let mainObject = new THREE.Object3D();
        let globalFaceOffset = 0;

        for (let resultMesh of resultContent.meshes) {
            let geometry = new THREE.BufferGeometry();

            let posArray = resultMesh.attributes.position.array;
            let idxArray = resultMesh.index.array;
            let normArray = resultMesh.attributes.normal ? resultMesh.attributes.normal.array : null;

            if (!(posArray instanceof Float32Array)) posArray = Float32Array.from(posArray);
            if (!(idxArray instanceof Uint32Array)) idxArray = Uint32Array.from(idxArray);
            if (normArray && !(normArray instanceof Float32Array)) normArray = Float32Array.from(normArray);

            if (!resultMesh.isCulled && idxArray.length <= 150000) {
                cullDegenerateFaces(resultMesh);
                posArray = resultMesh.attributes.position.array;
                idxArray = resultMesh.index.array;
                normArray = resultMesh.attributes.normal ? resultMesh.attributes.normal.array : null;
            }

            geometry.setAttribute('position', new THREE.Float32BufferAttribute(posArray, 3));
            if (normArray) {
                geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normArray, 3));
            }
            geometry.setIndex(new THREE.BufferAttribute(idxArray, 1));

            const brepFaces = resultMesh.brep_faces;
            const hasPerFaceMaterials = object.materialList &&
                                        object.materialList.length > 0 &&
                                        brepFaces &&
                                        brepFaces.length > 0;

            let mesh = null;
            if (hasPerFaceMaterials) {
                const meshMaterials = [];
                const localMatMap = new Map();
                const buckets = []; // per material index: list of [startIdx, countIdx] ranges

                for (let fIdx = 0; fIdx < brepFaces.length; fIdx++) {
                    const face = brepFaces[fIdx];
                    if (face.last < face.first) continue;

                    const globalFaceIdx = globalFaceOffset + fIdx;
                    const matData = (globalFaceIdx < object.materialList.length)
                        ? object.materialList[globalFaceIdx]
                        : null;

                    let r, g, b, trans, shininess, specular;
                    if (matData) {
                        const srgb = new THREE.Color().setRGB(...matData.diffuseRgb, THREE.SRGBColorSpace);
                        r = srgb.r;
                        g = srgb.g;
                        b = srgb.b;
                        trans = matData.transparency > 0 ? matData.transparency : (object.transparency || 0);
                        shininess = matData.shininess;
                        specular = matData.specularRgb;
                    } else if (face.color) {
                        r = face.color[0];
                        g = face.color[1];
                        b = face.color[2];
                        trans = object.transparency || 0;
                        shininess = 0.2;
                    } else {
                        const baseColor = object.GetColor();
                        r = baseColor.r;
                        g = baseColor.g;
                        b = baseColor.b;
                        trans = object.transparency || 0;
                        shininess = 0.2;
                    }

                    const mat = getOrCreateMaterial(r, g, b, trans, shininess, specular);
                    let localIdx = localMatMap.get(mat);
                    if (localIdx === undefined) {
                        localIdx = meshMaterials.length;
                        localMatMap.set(mat, localIdx);
                        meshMaterials.push(mat);
                        buckets.push([]);
                    }

                    const start = face.first * 3;
                    const count = (face.last - face.first + 1) * 3;
                    buckets[localIdx].push(start, count);
                }

                let meshMaterial = null;
                if (meshMaterials.length === 1) {
                    geometry.clearGroups();
                    meshMaterial = meshMaterials[0];
                } else if (meshMaterials.length > 1) {
                    // Reorder index buffer into 1 contiguous draw-call group per material
                    // (collapses thousands of per-face draw calls down to 2-4 draw calls!)
                    let totalGroupedIndices = 0;
                    for (const b of buckets) {
                        for (let j = 1; j < b.length; j += 2) totalGroupedIndices += b[j];
                    }
                    const packedIdx = new Uint32Array(totalGroupedIndices);
                    geometry.clearGroups();
                    let writeOff = 0;
                    for (let mIdx = 0; mIdx < buckets.length; mIdx++) {
                        const b = buckets[mIdx];
                        const groupStart = writeOff;
                        for (let j = 0; j < b.length; j += 2) {
                            const s = b[j];
                            const c = b[j + 1];
                            if (s >= 0 && s + c <= idxArray.length) {
                                packedIdx.set(idxArray.subarray(s, s + c), writeOff);
                                writeOff += c;
                            }
                        }
                        const groupCount = writeOff - groupStart;
                        if (groupCount > 0) {
                            geometry.addGroup(groupStart, groupCount, mIdx);
                        }
                    }
                    geometry.setIndex(new THREE.BufferAttribute(packedIdx, 1));
                    meshMaterial = meshMaterials;
                }
                if (meshMaterial) {
                    mesh = new THREE.Mesh(geometry, meshMaterial);
                }
            } else if (object.faceColors && brepFaces && brepFaces.length === object.faceColors.length) {
                mesh = buildMesh(geometry, brepFaces, object.faceColors, object.GetColor());
            }

            if (!mesh) {
                const baseColor = object.GetColor();
                const trans = object.transparency || 0;
                const meshMaterial = getOrCreateMaterial(baseColor.r, baseColor.g, baseColor.b, trans);
                mesh = new THREE.Mesh(geometry, meshMaterial);
            }
            mainObject.add(mesh);
            object3d.AddMesh(mesh);

            if (brepFaces) {
                globalFaceOffset += brepFaces.length;
            }
        }
        object3d.SetObject3d(mainObject);
        this.model.AddObject(object3d);
        return object3d;

    }

    AssignDataToModelObject(freecadObj, object3d) {
      if (freecadObj.shapeName !== null && freecadObj.shapeName !== '') {
        object3d.SetName (freecadObj.shapeName);
      } else if (freecadObj.name !== null) {
        object3d.SetName (freecadObj.name);
      }
      if (freecadObj.name !== null) {
        object3d.SetRealName (freecadObj.name);
      }
      if (freecadObj.properties !== null && freecadObj.properties.PropertyCount () > 0) {
        object3d.AddPropertyGroup (freecadObj.properties);
      }
      if (freecadObj.color !== null) {
        object3d.SetColor(freecadObj.color);
      }
    }
}
