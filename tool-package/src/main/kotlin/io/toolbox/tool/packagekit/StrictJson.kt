package io.toolbox.tool.packagekit

import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets

internal sealed interface JsonValue {
    data class ObjectValue(val values: Map<String, JsonValue>) : JsonValue
    data class ArrayValue(val values: List<JsonValue>) : JsonValue
    data class StringValue(val value: String) : JsonValue
    data class NumberValue(val value: BigDecimal) : JsonValue
    data class BooleanValue(val value: Boolean) : JsonValue
    data object NullValue : JsonValue
}

internal class JsonFormatException(message: String) : Exception(message)

internal object StrictJson {
    fun parse(bytes: ByteArray): JsonValue {
        val text = try {
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString()
        } catch (error: Exception) {
            throw JsonFormatException("JSON is not valid UTF-8: ${error.message}")
        }
        return Parser(text).parse()
    }

    private class Parser(private val text: String) {
        private var index = 0

        fun parse(): JsonValue {
            skipWhitespace()
            val value = readValue()
            skipWhitespace()
            if (index != text.length) fail("Trailing JSON data")
            return value
        }

        private sealed interface Container {
            class ObjectContainer(val values: LinkedHashMap<String, JsonValue> = linkedMapOf(), var key: String = "") : Container
            class ArrayContainer(val values: MutableList<JsonValue> = mutableListOf()) : Container
        }

        // Container nesting uses heap-backed frames rather than recursive JVM calls.
        // Valid input therefore has no fixed nesting-depth quota or stack-overflow edge.
        private fun readValue(): JsonValue {
            val containers = ArrayDeque<Container>()
            var value: JsonValue? = null
            while (true) {
                if (value == null) {
                    skipWhitespace()
                    if (index >= text.length) fail("Unexpected end of JSON")
                    when (text[index]) {
                        '{' -> {
                            index++
                            skipWhitespace()
                            val container = Container.ObjectContainer()
                            if (consume('}')) value = JsonValue.ObjectValue(container.values)
                            else {
                                readKey(container)
                                containers.addLast(container)
                                continue
                            }
                        }
                        '[' -> {
                            index++
                            skipWhitespace()
                            val container = Container.ArrayContainer()
                            if (consume(']')) value = JsonValue.ArrayValue(container.values)
                            else {
                                containers.addLast(container)
                                continue
                            }
                        }
                        '"' -> value = JsonValue.StringValue(readString())
                        't' -> value = readLiteral("true", JsonValue.BooleanValue(true))
                        'f' -> value = readLiteral("false", JsonValue.BooleanValue(false))
                        'n' -> value = readLiteral("null", JsonValue.NullValue)
                        '-', in '0'..'9' -> value = readNumber()
                        else -> fail("Unexpected character '${text[index]}'")
                    }
                }
                val completed = checkNotNull(value)
                if (containers.isEmpty()) return completed
                when (val container = containers.last()) {
                    is Container.ObjectContainer -> {
                        container.values[container.key] = completed
                        skipWhitespace()
                        if (consume('}')) {
                            containers.removeLast()
                            value = JsonValue.ObjectValue(container.values)
                            continue
                        }
                        expect(',')
                        skipWhitespace()
                        readKey(container)
                    }
                    is Container.ArrayContainer -> {
                        container.values += completed
                        skipWhitespace()
                        if (consume(']')) {
                            containers.removeLast()
                            value = JsonValue.ArrayValue(container.values)
                            continue
                        }
                        expect(',')
                    }
                }
                value = null
            }
        }

        private fun readKey(container: Container.ObjectContainer) {
            if (index >= text.length || text[index] != '"') fail("Object key must be a string")
            val key = readString()
            if (container.values.containsKey(key)) fail("Duplicate object key: $key")
            container.key = key
            skipWhitespace()
            expect(':')
        }

        private fun readString(): String {
            expect('"')
            // Cache payloads often contain large, unescaped Base64 strings.
            // Keep literal spans in the input until an escape requires decoding.
            val start = index
            while (index < text.length) {
                val character = text[index++]
                when {
                    character == '"' -> return text.substring(start, index - 1)
                    character == '\\' -> {
                        val result = StringBuilder(maxOf(16, index - start))
                        result.appendRange(text, start, index - 1).append(readEscape())
                        return readEscapedTail(result)
                    }
                    character.code < 0x20 -> fail("Control character in string")
                }
            }
            fail("Unterminated string")
        }

        private fun readEscapedTail(result: StringBuilder): String {
            while (index < text.length) {
                val character = text[index++]
                when {
                    character == '"' -> return result.toString()
                    character == '\\' -> result.append(readEscape())
                    character.code < 0x20 -> fail("Control character in string")
                    else -> result.append(character)
                }
            }
            fail("Unterminated string")
        }

        private fun readEscape(): Char {
            if (index >= text.length) fail("Unterminated escape")
            return when (val escaped = text[index++]) {
                '"', '\\', '/' -> escaped
                'b' -> '\b'
                'f' -> '\u000c'
                'n' -> '\n'
                'r' -> '\r'
                't' -> '\t'
                'u' -> {
                    if (index + 4 > text.length) fail("Incomplete Unicode escape")
                    // Exactly four ASCII hex digits: toIntOrNull(16) would also accept a sign
                    // ("+00A") and non-ASCII digits, which IntegrityJsonReader rejects.
                    var code = 0
                    repeat(4) {
                        val digit = jsonHexDigit(text[index]) ?: fail("Invalid Unicode escape")
                        code = code * 16 + digit
                        index++
                    }
                    code.toChar()
                }
                else -> fail("Invalid escape: \\$escaped")
            }
        }

        private fun readNumber(): JsonValue.NumberValue {
            val start = index
            consume('-')
            if (consume('0')) {
                if (index < text.length && text[index] in '0'..'9') fail("Leading zero in number")
            } else {
                readDigits(required = true)
            }
            if (consume('.')) readDigits(required = true)
            if (index < text.length && (text[index] == 'e' || text[index] == 'E')) {
                index++
                if (index < text.length && (text[index] == '+' || text[index] == '-')) index++
                readDigits(required = true)
            }
            return try {
                JsonValue.NumberValue(text.substring(start, index).toBigDecimal())
            } catch (error: NumberFormatException) {
                fail("Invalid number")
            }
        }

        private fun readDigits(required: Boolean) {
            val start = index
            while (index < text.length && text[index] in '0'..'9') index++
            if (required && start == index) fail("Expected digit")
        }

        private fun <T : JsonValue> readLiteral(literal: String, value: T): T {
            if (!text.startsWith(literal, index)) fail("Invalid literal")
            index += literal.length
            return value
        }

        private fun skipWhitespace() {
            while (index < text.length && text[index] in charArrayOf(' ', '\n', '\r', '\t')) index++
        }

        private fun consume(expected: Char): Boolean {
            if (index < text.length && text[index] == expected) {
                index++
                return true
            }
            return false
        }

        private fun expect(expected: Char) {
            if (!consume(expected)) fail("Expected '$expected'")
        }

        private fun fail(message: String): Nothing = throw JsonFormatException("$message at character $index")
    }
}

/** Value of one ASCII hex digit, or null. Shared by both strict JSON readers. */
internal fun jsonHexDigit(character: Char): Int? = when (character) {
    in '0'..'9' -> character - '0'
    in 'a'..'f' -> character - 'a' + 10
    in 'A'..'F' -> character - 'A' + 10
    else -> null
}

internal fun JsonValue.asObject(label: String): Map<String, JsonValue> =
    (this as? JsonValue.ObjectValue)?.values ?: throw JsonFormatException("$label must be an object")

internal fun JsonValue.asArray(label: String): List<JsonValue> =
    (this as? JsonValue.ArrayValue)?.values ?: throw JsonFormatException("$label must be an array")

internal fun JsonValue.asString(label: String): String =
    (this as? JsonValue.StringValue)?.value ?: throw JsonFormatException("$label must be a string")

internal fun JsonValue.asBoolean(label: String): Boolean =
    (this as? JsonValue.BooleanValue)?.value ?: throw JsonFormatException("$label must be a boolean")

internal fun JsonValue.asInt(label: String): Int {
    val number = (this as? JsonValue.NumberValue)?.value
        ?: throw JsonFormatException("$label must be an integer")
    return try {
        number.intValueExact()
    } catch (error: ArithmeticException) {
        throw JsonFormatException("$label must be an integer")
    }
}

internal fun Map<String, JsonValue>.requireOnly(label: String, allowed: Set<String>) {
    val unexpected = keys - allowed
    if (unexpected.isNotEmpty()) throw JsonFormatException("$label contains unsupported fields: ${unexpected.sorted()}")
}

internal fun Map<String, JsonValue>.required(name: String): JsonValue =
    this[name] ?: throw JsonFormatException("Missing required field: $name")
