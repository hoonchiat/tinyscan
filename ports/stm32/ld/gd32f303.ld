/* GD32F303xG: 1 MB flash, 96 KB RAM. Code and the program store stay in the
 * first 512 KB (bank 0, 2 KB pages, no wait states on code). */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 496K
    STORE (r)   : ORIGIN = 0x0807C000, LENGTH = 16K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 96K
}
__store_start = ORIGIN(STORE);
__store_end = ORIGIN(STORE) + LENGTH(STORE);
INCLUDE sections.ld
