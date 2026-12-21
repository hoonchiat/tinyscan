/* GD32F303: fits every size from xC (256 KB flash, 48 KB RAM) up. The last
 * 24 KB of the first 256 KB keep data (2 KB pages): 8 KB for retained
 * variables, then 16 KB for the program. */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 232K
    RETAIN (r)  : ORIGIN = 0x0803A000, LENGTH = 8K
    STORE (r)   : ORIGIN = 0x0803C000, LENGTH = 16K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 48K
}
__store_start = ORIGIN(STORE);
__store_end = ORIGIN(STORE) + LENGTH(STORE);
__retain_start = ORIGIN(RETAIN);
__retain_end = ORIGIN(RETAIN) + LENGTH(RETAIN);
INCLUDE sections.ld
