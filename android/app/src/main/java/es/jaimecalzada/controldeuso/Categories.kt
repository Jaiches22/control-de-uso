package es.jaimecalzada.controldeuso

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Categorías de webs (apuestas y adultos). Mismo formato que shared/categories.ts: hashes FNV-1a de 64 bits
 * de cada dominio de la lista, ordenados, en little-endian. Si cambia uno, hay que cambiar el otro.
 */
object Categories {
    val ALL = linkedMapOf("cat_adult" to "adult.bin", "cat_gambling" to "gambling.bin")

    fun fnv1a64(text: String): Long {
        var h = -0x340d631b7bdddcdbL // 0xcbf29ce484222325
        for (b in text.toByteArray(Charsets.UTF_8)) {
            h = h xor (b.toLong() and 0xff)
            h *= 0x100000001b3L
        }
        return h
    }

    fun load(bytes: ByteArray): LongArray {
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asLongBuffer()
        val out = LongArray(buf.remaining())
        buf.get(out)
        return out
    }

    /** a.b.ejemplo.com → [a.b.ejemplo.com, b.ejemplo.com, ejemplo.com] */
    fun domainAndParents(host: String): List<String> {
        val parts = host.lowercase().removePrefix("www.").removeSuffix(".").split(".")
        return (0..parts.size - 2).map { parts.subList(it, parts.size).joinToString(".") }
    }

    fun classify(host: String, sets: Map<String, LongArray>): String? {
        val hashes = domainAndParents(host).map { fnv1a64(it) }
        for ((id, _) in ALL) {
            val set = sets[id] ?: continue
            if (hashes.any { java.util.Arrays.binarySearch(set, it) >= 0 }) return id
        }
        return null
    }
}
