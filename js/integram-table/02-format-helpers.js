        isObjectFormat(json) {
            // Object format has id, type but not columns, data
            // First check if json is a valid object
            if (!json || typeof json !== 'object') {
                return false;
            }
            return json.hasOwnProperty('id') &&
                   json.hasOwnProperty('type') &&
                   !json.hasOwnProperty('columns') &&
                   !json.hasOwnProperty('data');
        }

        /**
         * Resolve the displayed name of a table / its first column (issue #2967).
         * A table may carry an `alias` (stored in the first column's attrs) that
         * overrides the raw term value used as both the table title and the first
         * column header. Falls back to the term value/name.
         */
        tableDisplayName(metadata) {
            if (!metadata) return '';
            if (metadata.alias) return metadata.alias;
            return metadata.val || metadata.value || metadata.name || '';
        }

        buildColumnFromMetadataReq(req) {
            const attrs = this.parseAttrs(req.attrs);
            const isReference = req.hasOwnProperty('ref_id');
            // Use req.granted if table is not fully writable; otherwise treat as writable (issue #1508)
            const reqGranted = this.isTableWritable() ? 1 : (req.granted === 'WRITE' ? 1 : 0);

            return {
                id: String(req.id),
                type: req.type || 'SHORT',
                // Use 'REF' format for reference fields to enable dropdown filter (issue #795)
                format: isReference ? 'REF' : this.mapTypeIdToFormat(req.type || 'SHORT'),
                name: attrs.alias || req.val,
                val: req.val, // Store original name for alias display (issue #945)
                granted: reqGranted,  // Use metadata granted for access control (issue #1508)
                ref: isReference ? req.orig : 0,
                ref_id: req.ref_id || null,
                orig: req.orig || null,
                colors: req.colors || null, // 5846: цветные метки значений справочника {id: "#hex"}
                attrs: req.attrs || '',
                unique: req.unique, // Store unique flag for column edit form (issue #1026)
                paramId: req.id, // For cell editing: use t{req.id} for requisite columns
                arr_id: req.arr_id || null // For table requisites (subordinate tables)
            };
        }

        /**
         * Контрастный цвет текста для бейджа цветной метки (issue #5846).
         * Из белого (#ffffff) и тёмного (#1f2933) берётся тот, у которого контраст
         * по WCAG (relative luminance) выше. Для не-hex входа возвращается ''
         * (вызывающий код опускает color в style).
         */
        refBadgeTextColor(hexColor) {
            let hex = String(hexColor).replace(/^#/, '');
            if (hex.length === 3 || hex.length === 4) {
                hex = hex.split('').map(ch => ch + ch).join('');
            }
            if (hex.length === 8) hex = hex.slice(0, 6); // #RRGGBBAA: альфа в расчёте контраста не участвует
            if (!/^[0-9a-fA-F]{6}$/.test(hex)) return '';
            const lin = i => {
                const v = parseInt(hex.slice(i, i + 2), 16) / 255;
                return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
            };
            const L = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
            const whiteContrast = 1.05 / (L + 0.05);
            const darkContrast = (L + 0.05) / 0.0712; // 0.0712 = luminance(#1f2933) + 0.05
            return whiteContrast >= darkContrast ? '#ffffff' : '#1f2933';
        }

        /**
         * Parse object format metadata and fetch data
         * Object format structure:
         * {
         *   "id": "3596",
         *   "type": "8",
         *   "val": "Задача",
         *   "reqs": [
         *     {"num": 1, "id": "3597", "val": "Описание", "type": "12", "orig": "119"},
         *     ...
         *   ]
         * }
         */
        async parseObjectFormat(metadata, append = false) {
            // Auto-set table title from metadata if not explicitly provided.
            // Prefer the table alias when present (issue #2967).
            if (!this.options.title) {
                const title = this.tableDisplayName(metadata);
                if (title) this.options.title = title;
            }

            // Store table-level granted value for access control (issue #1508)
            this.tableGranted = metadata.granted !== undefined ? metadata.granted : 'READ';

            // Store bulk delete-by-filter flag from metadata (issue #2749)
            this.tableDeletable = metadata.delete === '1' || metadata.delete === 1;

            // Convert metadata to columns format
            const columns = [];

            // Determine main column editability: WRITE if table is writable (issue #1508)
            const mainColGranted = this.isTableWritable() ? 1 : 0;

            // First column: use metadata.id as column id (not sequential index)
            columns.push({
                id: String(metadata.id),
                type: metadata.type || 'SHORT',
                format: this.mapTypeIdToFormat(metadata.type || 'SHORT'),
                name: this.tableDisplayName(metadata) || 'Значение', // alias overrides term value (issue #2967)
                val: metadata.val, // Original first-column name for alias display (issue #2967)
                alias: metadata.alias || '', // Table alias, if any (issue #2967)
                granted: mainColGranted,
                ref: 0,
                orig: metadata.id, // Store the original table id
                unique: metadata.unique, // Store unique flag for column edit form (issue #1026)
                paramId: metadata.id // For cell editing: use t{metadata.id} for first column
            });

            // Remaining columns from reqs array: use req.id as column id (not sequential index)
            if (metadata.reqs && Array.isArray(metadata.reqs)) {
                metadata.reqs.forEach((req, idx) => {
                    columns.push(this.buildColumnFromMetadataReq(req));
                });
            }

            // Now fetch data using object/{id}/?JSON_OBJ endpoint
            const apiBase = this.getApiBase();
            const tableId = metadata.id;
            this.objectTableId = tableId;  // Store table ID for _count=1 queries
            // In grouping mode, use LIMIT=1000 and disable scrolling (issue #502)
            const isGroupingMode = this.groupingEnabled && this.groupingColumns.length > 0;
            const requestSize = isGroupingMode ? 1000 : (this.options.pageSize + 1);
            const offset = (append && !isGroupingMode) ? this.loadedRecords : 0;
            let dataUrl = `${ apiBase }/object/${ tableId }/?JSON_OBJ&LIMIT=${ offset },${ requestSize }`;

            // Add parent ID filter if present (issue #563)
            if (this.options.parentId) {
                dataUrl += `&F_U=${ this.options.parentId }`;
            }

            // Add record ID filter if present (issue #563)
            if (this.options.recordId) {
                dataUrl += `&F_I=${ this.options.recordId }`;
            }

            // Apply filters if any
            const filters = this.filters || {};
            const filterParams = new URLSearchParams();

            Object.keys(filters).forEach(colId => {
                const filter = filters[colId];
                if (filter.value || filter.type === '%' || filter.type === '!%') {
                    const column = columns.find(c => c.id === colId);
                    if (column) {
                        this.applyFilter(filterParams, column, filter);
                    }
                }
            });

            // Add filter parameters to URL
            if (filterParams.toString()) {
                dataUrl += `&${ filterParams.toString() }`;
            }

            // Add ORDER parameter for sorting
            const orderValue = this.getOrderParamValue();
            if (orderValue !== null) {
                dataUrl += `&ORDER=${ orderValue }`;
            }

            // Forward GET parameters from page URL (issue #476)
            const pageParams = this.getPageUrlParams();
            if (pageParams.toString()) {
                dataUrl += `&${ pageParams.toString() }`;
            }

            // Fetch data
            const dataResponse = await fetch(dataUrl);
            const dataArray = await dataResponse.json();

            // Detect metadata drift: the metadata response and the data response
            // were fetched separately, so they may disagree if the schema
            // changed between the two requests (issue #2526). When a row's `r`
            // length differs from the column count built above, re-fetch the
            // metadata and rebuild columns from the fresh response.
            if (Array.isArray(dataArray) && dataArray.length > 0 &&
                dataArray.some(item => Array.isArray(item.r) && item.r.length !== columns.length)) {
                delete this.metadataCache[tableId];
                this.globalMetadata = null;
                this.globalMetadataPromise = null;
                this.clearSharedGlobalMetadata();  // schema changed — refetch fresh, not the page-shared copy (issue #4252)
                const refreshedMetadata = await this.fetchMetadata(tableId);
                columns.length = 0;
                columns.push({
                    id: String(refreshedMetadata.id),
                    type: refreshedMetadata.type || 'SHORT',
                    format: this.mapTypeIdToFormat(refreshedMetadata.type || 'SHORT'),
                    name: this.tableDisplayName(refreshedMetadata) || 'Значение', // alias overrides term value (issue #2967)
                    val: refreshedMetadata.val,
                    alias: refreshedMetadata.alias || '',
                    granted: mainColGranted,
                    ref: 0,
                    orig: refreshedMetadata.id,
                    unique: refreshedMetadata.unique,
                    paramId: refreshedMetadata.id
                });
                if (refreshedMetadata.reqs && Array.isArray(refreshedMetadata.reqs)) {
                    refreshedMetadata.reqs.forEach(req => {
                        columns.push(this.buildColumnFromMetadataReq(req));
                    });
                }
                this.tableGranted = refreshedMetadata.granted !== undefined ? refreshedMetadata.granted : 'READ';
                this.tableDeletable = refreshedMetadata.delete === '1' || refreshedMetadata.delete === 1;
            }

            // Transform object format data to row format
            // Input: [{ i: 5151, u: 333, o: 1, r: ["val1", "val2"] }]
            // Output: [["val1", "val2"]]
            let rows = [];
            if (Array.isArray(dataArray)) {
                rows = dataArray.map(item => item.r || []);
            }

            return {
                columns: columns,
                rows: rows,
                rawData: Array.isArray(dataArray) ? dataArray : []  // Preserve raw data with 'i' keys
            };
        }

        /**
         * Check if the response is a JSON_OBJ array format: [{i, u, o, r}, ...]
         * This format is returned by object/{typeId}/?JSON_OBJ endpoints
         */
        isJsonDataArrayFormat(json) {
            // Non-empty array with {i, r} objects
            if (Array.isArray(json) && json.length > 0 &&
                json[0].hasOwnProperty('i') &&
                json[0].hasOwnProperty('r') &&
                Array.isArray(json[0].r)) {
                return true;
            }
            // Empty array when apiUrl contains JSON_OBJ
            if (Array.isArray(json) && json.length === 0 &&
                this.options.apiUrl && this.options.apiUrl.includes('JSON_OBJ')) {
                return true;
            }
            return false;
        }

        /**
         * Parse JSON_OBJ array format and fetch metadata for column definitions
         * Input format: [{i: 3598, u: 1, o: 0, r: ["val1", "val2", ...]}, ...]
         */
        async parseJsonDataArray(dataArray, append = false) {
            // Extract typeId from the apiUrl
            // Supports multiple URL formats:
            // - /object/3596/?JSON_OBJ -> 3596
            // - /metadata/332 -> 332
            // - /crm/metadata/332 -> 332
            // - /crm/object/3596/ -> 3596
            let typeId = null;

            // Try /object/{id} pattern first
            const objectMatch = this.options.apiUrl.match(/\/object\/(\d+)/);
            if (objectMatch) {
                typeId = objectMatch[1];
            }

            // Try /metadata/{id} pattern
            if (!typeId) {
                const metadataMatch = this.options.apiUrl.match(/\/metadata\/(\d+)/);
                if (metadataMatch) {
                    typeId = metadataMatch[1];
                }
            }

            // Try to get from already stored objectTableId
            if (!typeId && this.objectTableId) {
                typeId = this.objectTableId;
            }

            // Try to extract from any /{database}/{endpoint}/{id} pattern
            if (!typeId) {
                const genericMatch = this.options.apiUrl.match(/\/(\d+)(?:\/|\?|$)/);
                if (genericMatch) {
                    typeId = genericMatch[1];
                }
            }

            if (!typeId) {
                throw new Error(`Cannot determine typeId from apiUrl: ${this.options.apiUrl}. Expected patterns: /object/{id}, /metadata/{id}, or /{id}`);
            }
            this.objectTableId = typeId;  // Store table ID for _count=1 queries

            // Detect metadata drift: if the cached columns don't match the row
            // shape (issue #2526) or the column order moved on the server
            // (issue #4364), drop them so the block below re-fetches fresh
            // metadata.
            if (this.shouldRebuildColumns(dataArray, append)) {
                await this.reloadTableMetadata(typeId, this.hasRowColumnCountMismatch(dataArray));
            }

            // Fetch metadata if columns are not yet loaded
            if (this.columns.length === 0) {
                // Use fetchMetadata() to leverage globalMetadata cache and avoid redundant requests (issue #783)
                const metadata = await this.fetchMetadata(typeId);

                // Auto-set table title from metadata if not explicitly provided.
                // Prefer the table alias when present (issue #2967).
                if (!this.options.title) {
                    const title = this.tableDisplayName(metadata);
                    if (title) this.options.title = title;
                }

                // Store table-level granted value for access control (issue #1508)
                this.tableGranted = metadata.granted !== undefined ? metadata.granted : 'READ';

                // Store bulk delete-by-filter flag from metadata (issue #2749)
                this.tableDeletable = metadata.delete === '1' || metadata.delete === 1;

                // Convert metadata to columns format
                const columns = [];

                // Determine main column editability: WRITE if table is writable (issue #1508)
                const mainColGranted = this.isTableWritable() ? 1 : 0;

                // Add main value column (use metadata.id as column id for correct FR_{id} filter params - issue #793)
                columns.push({
                    id: String(metadata.id),
                    type: metadata.type || 'SHORT',
                    format: this.mapTypeIdToFormat(metadata.type || 'SHORT'),
                    name: this.tableDisplayName(metadata) || 'Значение', // alias overrides term value (issue #2967)
                    val: metadata.val, // Original first-column name for alias display (issue #2967)
                    alias: metadata.alias || '', // Table alias, if any (issue #2967)
                    granted: mainColGranted,
                    ref: 0,
                    orig: metadata.id,
                    unique: metadata.unique, // Store unique flag for column edit form (issue #1026)
                    paramId: metadata.id // For cell editing: use t{metadata.id} for first column
                });

                // Add requisite columns (use req.id as column id for correct FR_{id} filter params - issue #793)
                if (metadata.reqs && Array.isArray(metadata.reqs)) {
                    metadata.reqs.forEach((req, idx) => {
                        columns.push(this.buildColumnFromMetadataReq(req));
                    });
                }

                this.columns = columns;
            }

            // Transform JSON_OBJ array to row format
            // LIMIT is already applied server-side via the fetch URL in loadDataFromReport
            const rows = dataArray.map(item => item.r || []);

            return {
                columns: this.columns,
                rows: rows,
                rawData: dataArray  // Preserve raw data with 'i' keys
            };
        }

        async fetchTotalCount() {
            // Avoid stacking requests if the user clicks the count repeatedly (issue #2795).
            if (this.isFetchingTotalCount) return;
            this.beginRequest();
            // Show a small non-clickable spinner in place of the number while we recount (issue #2795).
            this.isFetchingTotalCount = true;
            this.updateScrollCounterTotal();
            try {
                let countUrl;

                if (this.objectTableId) {
                    // Object/JSON_OBJ format: use _count=1 on the JSON_OBJ endpoint
                    const apiBase = this.getApiBase();
                    const params = new URLSearchParams({
                        _count: '1'
                    });

                    // Apply current filters
                    const filters = this.filters || {};
                    Object.keys(filters).forEach(colId => {
                        const filter = filters[colId];
                        if (filter.value || filter.type === '%' || filter.type === '!%') {
                            const column = this.columns.find(c => c.id === colId);
                            if (column) {
                                this.applyFilter(params, column, filter);
                            }
                        }
                    });

                    // Add parent filter if applicable
                    if (this.options.parentId) {
                        params.set('F_U', this.options.parentId);
                    }

                    // Forward GET parameters from page URL (issue #476)
                    this.appendPageUrlParams(params);

                    countUrl = `${ apiBase }/object/${ this.objectTableId }/?JSON_OBJ&${ params }`;
                } else {
                    // Report format: use RECORD_COUNT=1 on the report URL
                    const params = new URLSearchParams({
                        RECORD_COUNT: '1'
                    });

                    const filters = this.filters || {};
                    Object.keys(filters).forEach(colId => {
                        const filter = filters[colId];
                        if (filter.value || filter.type === '%' || filter.type === '!%') {
                            const column = this.columns.find(c => c.id === colId);
                            if (column) {
                                this.applyFilter(params, column, filter);
                            }
                        }
                    });

                    // Forward GET parameters from page URL (issue #476)
                    this.appendPageUrlParams(params);

                    const separator = this.options.apiUrl.includes('?') ? '&' : '?';
                    countUrl = `${ this.options.apiUrl }${ separator }${ params }`;
                }

                const response = await fetch(countUrl);
                const result = await response.json();
                this.totalRows = parseInt(result.count, 10);
            } catch (error) {
                console.error('Error fetching total count:', error);
            } finally {
                // Clear the spinner and show the (re)counted number — or restore the
                // previous value on error — in place, without a full re-render (issue #2795).
                this.isFetchingTotalCount = false;
                this.endRequest();
                this.updateScrollCounterTotal();
            }
        }

        /**
         * Get the default filter type symbol for a given column format.
         * NUMBER, SIGNED, DATE, DATETIME use '=' (equals) by default (issue #539).
         * All other types use '^' (starts with) by default.
         */
