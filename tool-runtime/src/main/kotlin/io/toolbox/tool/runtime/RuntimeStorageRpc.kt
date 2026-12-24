package io.toolbox.tool.runtime

interface RuntimeStorageHandler {
    suspend fun get(key: String): RpcValue?
    suspend fun set(key: String, value: RpcValue)
    suspend fun remove(key: String)
    suspend fun keys(): List<String>
    suspend fun clear()
}

data class RuntimeStorageSet(val key: String, val value: RpcValue)

data class RuntimeStorageMutation(
    val set: List<RuntimeStorageSet> = emptyList(),
    val remove: List<String> = emptyList(),
)

/** Ordinary storage only: secure storage deliberately has no batch interface. */
interface RuntimeBatchStorageHandler : RuntimeStorageHandler {
    suspend fun getMany(keys: List<String>): List<RpcValue?>
    suspend fun apply(mutation: RuntimeStorageMutation)
}

data class RuntimeRecordItem(
    val id: String,
    val groupKey: String = "",
    val tag1: String = "",
    val tag2: String = "",
    val sortPrimary: String = "",
    val sortSecondary: String = "",
    val searchText: String = "",
    val dedupeKey1: String = "",
    val dedupeKey2: String = "",
    val value: RpcValue,
    val updatedAt: Long = 0L,
)

data class RuntimeRecordPatchItem(
    val id: String,
    val groupKey: String? = null,
    val tag1: String? = null,
    val tag2: String? = null,
    val sortPrimary: String? = null,
    val sortSecondary: String? = null,
    val searchText: String? = null,
    val dedupeKey1: String? = null,
    val dedupeKey2: String? = null,
    val value: RpcValue? = null,
)

data class RuntimeRecordQueryRequest(
    val collection: String,
    val ids: List<String>? = null,
    val groupKeys: List<String>? = null,
    val tag1: String? = null,
    val tag1Not: String? = null,
    val tag2: String? = null,
    val search: String? = null,
    val sortBy: String = "primary",
    val descending: Boolean = true,
    val sortMin: String? = null,
    val sortMax: String? = null,
    val dedupe: String = "none",
    val dedupeGroupKeys: List<String>? = null,
    val dedupeTag2Only: String? = null,
    val limit: Int = 50,
    val offset: Int = 0,
    val idsOnly: Boolean = false,
)

data class RuntimeRecordQueryResult(
    val items: List<RuntimeRecordItem>,
    val ids: List<String>,
    val total: Int,
    val hasMore: Boolean,
)

data class RuntimeRecordCountRequest(
    val collection: String,
    val groupKeys: List<String>? = null,
    val tag1: String? = null,
    val tag1Not: String? = null,
    val tag2: String? = null,
    val dedupe: String = "none",
    val dedupeGroupKeys: List<String>? = null,
    val sortBy: String = "primary",
    val descending: Boolean = true,
)

data class RuntimeRecordCountResult(
    val byGroup: Map<String, Int>,
    val total: Int,
)

data class RuntimeRecordDeleteRequest(
    val collection: String,
    val ids: List<String>? = null,
    val groupKeys: List<String>? = null,
    val tag1: String? = null,
    val tag2: String? = null,
    val all: Boolean = false,
)

interface RuntimeRecordStorageHandler {
    suspend fun get(collection: String, ids: List<String>): List<RuntimeRecordItem>
    suspend fun put(collection: String, items: List<RuntimeRecordItem>)
    suspend fun patch(collection: String, patches: List<RuntimeRecordPatchItem>): List<RuntimeRecordItem>
    suspend fun delete(request: RuntimeRecordDeleteRequest): Int
    suspend fun query(request: RuntimeRecordQueryRequest): RuntimeRecordQueryResult
    suspend fun counts(request: RuntimeRecordCountRequest): RuntimeRecordCountResult
    suspend fun clear(collection: String?)
}

internal suspend fun RuntimeRpcDispatcher.invokeStorage(
    method: String,
    params: RpcValue.ObjectValue,
): RpcValue = when (method) {
    "storage.get" -> requireHandler(handlers.storage).get(params.requiredKey()) ?: RpcValue.Null
    "storage.getMany" -> {
        params.requireOnly("keys")
        val keys = params.storageKeys("keys")
        RpcValue.ArrayValue(requireHandler(handlers.storage as? RuntimeBatchStorageHandler).getMany(keys).map { it ?: RpcValue.Null })
    }
    "storage.apply" -> {
        val mutation = params.storageMutation()
        requireHandler(handlers.storage as? RuntimeBatchStorageHandler).apply(mutation)
        RpcValue.Null
    }
    "storage.set" -> {
        requireHandler(handlers.storage).set(params.requiredKey(), params.required("value"))
        RpcValue.Null
    }
    "storage.remove" -> {
        requireHandler(handlers.storage).remove(params.requiredKey())
        RpcValue.Null
    }
    "storage.keys" -> RpcValue.ArrayValue(
        requireHandler(handlers.storage).keys().map(RpcValue::StringValue),
    )
    "storage.clear" -> {
        requireHandler(handlers.storage).clear()
        RpcValue.Null
    }
    "storage.records.get" -> {
        params.requireOnly("collection", "ids")
        val collection = params.requiredRecordKey("collection")
        val ids = params.storageKeys("ids")
        RpcValue.ArrayValue(requireHandler(handlers.records).get(collection, ids).map(RuntimeRecordItem::toRpcValue))
    }
    "storage.records.put" -> {
        params.requireOnly("collection", "items")
        val collection = params.requiredRecordKey("collection")
        val items = params.recordItems("items")
        requireHandler(handlers.records).put(collection, items)
        RpcValue.Null
    }
    "storage.records.patch" -> {
        params.requireOnly("collection", "patches")
        val collection = params.requiredRecordKey("collection")
        val patches = params.recordPatches("patches")
        RpcValue.ArrayValue(requireHandler(handlers.records).patch(collection, patches).map(RuntimeRecordItem::toRpcValue))
    }
    "storage.records.delete" -> {
        val request = params.recordDeleteRequest()
        val deleted = requireHandler(handlers.records).delete(request)
        RpcValue.ObjectValue(mapOf("deleted" to RpcValue.Number(deleted.toDouble())))
    }
    "storage.records.query" -> {
        val request = params.recordQueryRequest()
        val result = requireHandler(handlers.records).query(request)
        RpcValue.ObjectValue(
            mapOf(
                "items" to RpcValue.ArrayValue(result.items.map(RuntimeRecordItem::toRpcValue)),
                "ids" to RpcValue.ArrayValue(result.ids.map(RpcValue::StringValue)),
                "total" to RpcValue.Number(result.total.toDouble()),
                "hasMore" to RpcValue.Bool(result.hasMore),
            ),
        )
    }
    "storage.records.counts" -> {
        val request = params.recordCountRequest()
        val result = requireHandler(handlers.records).counts(request)
        RpcValue.ObjectValue(
            mapOf(
                "byGroup" to RpcValue.ObjectValue(result.byGroup.mapValues { RpcValue.Number(it.value.toDouble()) }),
                "total" to RpcValue.Number(result.total.toDouble()),
            ),
        )
    }
    "storage.records.clear" -> {
        params.requireOnly("collection")
        val collection = if ("collection" in params.value && params.value["collection"] != RpcValue.Null) {
            params.requiredRecordKey("collection")
        } else {
            null
        }
        requireHandler(handlers.records).clear(collection)
        RpcValue.Null
    }
    "storage.secure.get" -> requireHandler(handlers.secureStorage).get(params.requiredKey()) ?: RpcValue.Null
    "storage.secure.set" -> {
        requireHandler(handlers.secureStorage).set(params.requiredKey(), params.required("value"))
        RpcValue.Null
    }
    "storage.secure.remove" -> {
        requireHandler(handlers.secureStorage).remove(params.requiredKey())
        RpcValue.Null
    }
    else -> noNativeHandler()
}

private fun RuntimeRecordItem.toRpcValue(): RpcValue.ObjectValue = RpcValue.ObjectValue(
    mapOf(
        "id" to RpcValue.StringValue(id),
        "groupKey" to RpcValue.StringValue(groupKey),
        "tag1" to RpcValue.StringValue(tag1),
        "tag2" to RpcValue.StringValue(tag2),
        "sortPrimary" to RpcValue.StringValue(sortPrimary),
        "sortSecondary" to RpcValue.StringValue(sortSecondary),
        "value" to value,
        "updatedAt" to RpcValue.Number(updatedAt.toDouble()),
    ),
)

private fun RpcValue.ObjectValue.requiredRecordKey(name: String): String {
    val key = requiredString(name)
    require(key.isNotBlank() && key.none(Char::isISOControl))
    return key
}

private fun RpcValue.ObjectValue.optionalStringList(name: String): List<String>? {
    val raw = value[name] ?: return null
    if (raw == RpcValue.Null) return null
    val entries = (raw as? RpcValue.ArrayValue)?.value ?: throw IllegalArgumentException(name)
    return entries.map { entry ->
        (entry as? RpcValue.StringValue)?.value ?: throw IllegalArgumentException(name)
    }
}

private fun RpcValue.ObjectValue.optionalNullableString(name: String): String? {
    val raw = value[name] ?: return null
    if (raw == RpcValue.Null) return null
    return (raw as? RpcValue.StringValue)?.value ?: throw IllegalArgumentException(name)
}

private fun RpcValue.ObjectValue.recordItems(name: String): List<RuntimeRecordItem> {
    val entries = (required(name) as? RpcValue.ArrayValue)?.value ?: throw IllegalArgumentException(name)
    return entries.map { entry ->
        val item = entry as? RpcValue.ObjectValue ?: throw IllegalArgumentException(name)
        item.requireOnly(
            "id", "groupKey", "tag1", "tag2", "sortPrimary", "sortSecondary",
            "searchText", "dedupeKey1", "dedupeKey2", "value",
        )
        val id = item.requiredRecordKey("id")
        val value = item.required("value")
        requireStorageJson(value)
        RuntimeRecordItem(
            id = id,
            groupKey = item.optionalNullableString("groupKey") ?: "",
            tag1 = item.optionalNullableString("tag1") ?: "",
            tag2 = item.optionalNullableString("tag2") ?: "",
            sortPrimary = item.optionalNullableString("sortPrimary") ?: "",
            sortSecondary = item.optionalNullableString("sortSecondary") ?: "",
            searchText = item.optionalNullableString("searchText") ?: "",
            dedupeKey1 = item.optionalNullableString("dedupeKey1") ?: "",
            dedupeKey2 = item.optionalNullableString("dedupeKey2") ?: "",
            value = value,
        )
    }
}

private fun RpcValue.ObjectValue.recordPatches(name: String): List<RuntimeRecordPatchItem> {
    val entries = (required(name) as? RpcValue.ArrayValue)?.value ?: throw IllegalArgumentException(name)
    return entries.map { entry ->
        val item = entry as? RpcValue.ObjectValue ?: throw IllegalArgumentException(name)
        item.requireOnly(
            "id", "groupKey", "tag1", "tag2", "sortPrimary", "sortSecondary",
            "searchText", "dedupeKey1", "dedupeKey2", "value",
        )
        val id = item.requiredRecordKey("id")
        val value = if ("value" in item.value) item.required("value").also(::requireStorageJson) else null
        RuntimeRecordPatchItem(
            id = id,
            groupKey = item.optionalNullableString("groupKey"),
            tag1 = item.optionalNullableString("tag1"),
            tag2 = item.optionalNullableString("tag2"),
            sortPrimary = item.optionalNullableString("sortPrimary"),
            sortSecondary = item.optionalNullableString("sortSecondary"),
            searchText = item.optionalNullableString("searchText"),
            dedupeKey1 = item.optionalNullableString("dedupeKey1"),
            dedupeKey2 = item.optionalNullableString("dedupeKey2"),
            value = value,
        )
    }
}

private fun RpcValue.ObjectValue.recordDeleteRequest(): RuntimeRecordDeleteRequest {
    requireOnly("collection", "ids", "groupKeys", "tag1", "tag2", "all")
    val collection = requiredRecordKey("collection")
    val ids = optionalStringList("ids")?.onEach { require(it.isNotBlank() && it.none(Char::isISOControl)) }
    val groupKeys = optionalStringList("groupKeys")
    val tag1 = optionalNullableString("tag1")
    val tag2 = optionalNullableString("tag2")
    val all = optionalBoolean("all") ?: false
    return RuntimeRecordDeleteRequest(collection, ids, groupKeys, tag1, tag2, all)
}

private fun RpcValue.ObjectValue.recordQueryRequest(): RuntimeRecordQueryRequest {
    requireOnly(
        "collection", "ids", "groupKeys", "tag1", "tag1Not", "tag2", "search",
        "sortBy", "descending", "sortMin", "sortMax", "dedupe", "dedupeGroupKeys",
        "dedupeTag2Only", "limit", "offset", "idsOnly",
    )
    val collection = requiredRecordKey("collection")
    val sortBy = optionalNullableString("sortBy") ?: "primary"
    require(sortBy == "primary" || sortBy == "secondary")
    val dedupe = optionalNullableString("dedupe") ?: "none"
    require(dedupe == "none" || dedupe == "key1" || dedupe == "key2" || dedupe == "either")
    return RuntimeRecordQueryRequest(
        collection = collection,
        ids = optionalStringList("ids"),
        groupKeys = optionalStringList("groupKeys"),
        tag1 = optionalNullableString("tag1"),
        tag1Not = optionalNullableString("tag1Not"),
        tag2 = optionalNullableString("tag2"),
        search = optionalNullableString("search"),
        sortBy = sortBy,
        descending = optionalBoolean("descending") ?: true,
        sortMin = optionalNullableString("sortMin"),
        sortMax = optionalNullableString("sortMax"),
        dedupe = dedupe,
        dedupeGroupKeys = optionalStringList("dedupeGroupKeys"),
        dedupeTag2Only = optionalNullableString("dedupeTag2Only"),
        limit = optionalInt("limit", 0, 50_000) ?: 50,
        offset = optionalInt("offset", 0, Int.MAX_VALUE) ?: 0,
        idsOnly = optionalBoolean("idsOnly") ?: false,
    )
}

private fun RpcValue.ObjectValue.recordCountRequest(): RuntimeRecordCountRequest {
    requireOnly("collection", "groupKeys", "tag1", "tag1Not", "tag2", "dedupe", "dedupeGroupKeys", "sortBy", "descending")
    val collection = requiredRecordKey("collection")
    val sortBy = optionalNullableString("sortBy") ?: "primary"
    require(sortBy == "primary" || sortBy == "secondary")
    val dedupe = optionalNullableString("dedupe") ?: "none"
    require(dedupe == "none" || dedupe == "key1" || dedupe == "key2" || dedupe == "either")
    return RuntimeRecordCountRequest(
        collection = collection,
        groupKeys = optionalStringList("groupKeys"),
        tag1 = optionalNullableString("tag1"),
        tag1Not = optionalNullableString("tag1Not"),
        tag2 = optionalNullableString("tag2"),
        dedupe = dedupe,
        dedupeGroupKeys = optionalStringList("dedupeGroupKeys"),
        sortBy = sortBy,
        descending = optionalBoolean("descending") ?: true,
    )
}

private fun RpcValue.ObjectValue.storageKeys(name: String): List<String> {
    val entries = (required(name) as? RpcValue.ArrayValue)?.value ?: throw IllegalArgumentException(name)

    return entries.map { entry ->
        val key = (entry as? RpcValue.StringValue)?.value ?: throw IllegalArgumentException(name)
        require(key.isNotBlank() && key.none(Char::isISOControl))
        key
    }
}

private fun RpcValue.ObjectValue.storageMutation(): RuntimeStorageMutation {
    requireOnly("set", "remove")
    val set = value["set"]?.let { raw ->
        val entries = (raw as? RpcValue.ArrayValue)?.value ?: throw IllegalArgumentException("set")

        entries.map { entry ->
            val item = entry as? RpcValue.ObjectValue ?: throw IllegalArgumentException("set")
            item.requireOnly("key", "value")
            val key = item.requiredKey()
            require(key.isNotBlank())
            val value = item.required("value")
            requireStorageJson(value)
            RuntimeStorageSet(key, value)
        }
    }.orEmpty()
    val remove = if ("remove" in value) storageKeys("remove") else emptyList()
    val keys = set.map { it.key } + remove
    require(keys.distinct().size == keys.size)
    return RuntimeStorageMutation(set, remove)
}

private fun requireStorageJson(value: RpcValue) {
    val pending = ArrayDeque<RpcValue>()
    pending.addLast(value)
    while (pending.isNotEmpty()) {
        when (val item = pending.removeLast()) {
            is RpcValue.Number -> require(item.value.isFinite())
            is RpcValue.ArrayValue -> pending.addAll(item.value)
            is RpcValue.ObjectValue -> pending.addAll(item.value.values)
            else -> Unit
        }
    }
}

private fun RpcValue.ObjectValue.requiredKey(): String {
    val key = requiredString("key")
    require(!key.any(Char::isISOControl))
    return key
}
