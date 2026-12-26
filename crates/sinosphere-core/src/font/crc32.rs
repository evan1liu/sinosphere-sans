//! Zero-dependency IEEE 802.3 CRC-32 with O(log n) GF(2) `crc32_combine` (`crc32.ts`).

const fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut n = 0usize;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
}

static CRC32_TABLE: [u32; 256] = build_crc32_table();

pub fn crc32_update(crc: u32, bytes: &[u8]) -> u32 {
    let mut c = crc ^ 0xffff_ffff;
    for &b in bytes {
        c = CRC32_TABLE[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
    }
    c ^ 0xffff_ffff
}

pub fn crc32_bytes(bytes: &[u8]) -> u32 {
    crc32_update(0, bytes)
}

fn gf2_mul(mat: &[u32; 32], mut vec: u32) -> u32 {
    let (mut sum, mut i) = (0u32, 0usize);
    while vec != 0 {
        if vec & 1 != 0 { sum ^= mat[i]; }
        vec >>= 1;
        i += 1;
    }
    sum
}

fn gf2_square(sq: &mut [u32; 32], mat: &[u32; 32]) {
    for n in 0..32 { sq[n] = gf2_mul(mat, mat[n]); }
}

pub fn crc32_combine(crc1: u32, crc2: u32, len2: u64) -> u32 {
    if len2 == 0 { return crc1; }
    let (mut odd, mut even) = ([0u32; 32], [0u32; 32]);
    odd[0] = 0xedb8_8320;
    for (n, slot) in odd.iter_mut().enumerate().skip(1) { *slot = 1u32 << (n - 1); }
    gf2_square(&mut even, &odd);
    gf2_square(&mut odd, &even);
    let (mut c1, mut rem) = (crc1, len2);
    while rem != 0 {
        gf2_square(&mut even, &odd);
        if rem & 1 != 0 { c1 = gf2_mul(&even, c1); }
        rem >>= 1;
        if rem == 0 { break; }
        gf2_square(&mut odd, &even);
        if rem & 1 != 0 { c1 = gf2_mul(&odd, c1); }
        rem >>= 1;
    }
    c1 ^ crc2
}
