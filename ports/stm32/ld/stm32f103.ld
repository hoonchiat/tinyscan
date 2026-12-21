/* STM32F103x8: 64 KB flash, 20 KB RAM. The last 9 KB keep data: 4 KB
 * (four 1 KB pages) for retained variables, then 5 KB for the program. */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 55K
    RETAIN (r)  : ORIGIN = 0x0800DC00, LENGTH = 4K
    STORE (r)   : ORIGIN = 0x0800EC00, LENGTH = 5K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 20K
}
__store_start = ORIGIN(STORE);
__store_end = ORIGIN(STORE) + LENGTH(STORE);
__retain_start = ORIGIN(RETAIN);
__retain_end = ORIGIN(RETAIN) + LENGTH(RETAIN);
INCLUDE sections.ld
