/* GD32F303: fits every size from xC (256 KB flash, 48 KB RAM) up. The
 * program store is the last 16 KB of the first 256 KB (2 KB pages). */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 240K
    STORE (r)   : ORIGIN = 0x0803C000, LENGTH = 16K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 48K
}
__store_start = ORIGIN(STORE);
__store_end = ORIGIN(STORE) + LENGTH(STORE);
INCLUDE sections.ld
