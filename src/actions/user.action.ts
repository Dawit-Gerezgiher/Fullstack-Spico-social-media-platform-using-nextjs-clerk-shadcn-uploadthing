"use server";

import { prisma } from "@/lib/prisma";
import { auth, currentUser } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";

/**
 * Ensures the Clerk user exists in the database.
 * If missing, creates and returns it.
 */
export async function syncUser() {
  try {
    const { userId } = await auth();
    const user = await currentUser();

    if (!userId || !user) {
      console.warn("⚠️ syncUser: No authenticated Clerk user found");
      return null;
    }

    // Check if user already exists in Prisma
    let dbUser = await prisma.user.findUnique({
      where: { clerkId: userId },
    });

    if (!dbUser) {
      console.log("🆕 Creating new DB user for:", userId);
      dbUser = await prisma.user.create({
        data: {
          clerkId: userId,
          name: `${user.firstName || ""} ${user.lastName || ""}`.trim(),
          username:
            user.username ?? user.emailAddresses[0].emailAddress.split("@")[0],
          email: user.emailAddresses[0].emailAddress,
          image: user.imageUrl,
        },
      });
    } else {
      console.log("✅ Existing DB user found:", dbUser.id);
    }

    return dbUser;
  } catch (err) {
    console.error("❌ syncUser error:", err);
    return null;
  }
}

/**
 * Finds a Prisma user by Clerk ID.
 */
export async function getUserById(clerkId: string) {
  return prisma.user.findUnique({
    where: { clerkId },
    include: {
      _count: {
        select: {
          followers: true,
          following: true,
          posts: true,
        },
      },
    },
  });
}

/**
 * Retrieves the current Clerk user's corresponding Prisma user ID.
 * Syncs automatically if missing.
 */
export async function getDbUserId() {
  try {
    const { userId: clerkId } = await auth();
    if (!clerkId) return null;

    // Try to fetch user from DB
    let user = await getUserById(clerkId);

    if (!user) {
      console.warn("⚠️ User not found in DB — syncing...");
      const syncedUser = await syncUser();
      if (!syncedUser) throw new Error("syncUser returned null");

      // Double-check after syncing
      user = await getUserById(clerkId);
    }

    if (!user) {
      throw new Error("user not found after sync attempt");
    }

    console.log("✅ getDbUserId: returning ID:", user.id);
    return user.id; // string id (cuid)
  } catch (err) {
    console.error("❌ getDbUserId error:", err);
    throw new Error("Failed to get DB user ID");
  }
}

export async function getRandomUsers() {
  try {
    const userId = await getDbUserId();
    if(!userId) return []
    const randomUsers = prisma.user.findMany({
      where: {
        AND: [
          // { NOT: { id: userId } },
          {
            NOT: {
              followers: {
                some: { followerId: userId },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        name: true,
        username: true,
        image: true,
        _count: {
          select: {
            followers: true,
          },
        },
      },
      take: 3,
    });
    return randomUsers;
  } catch (error) {
    console.log("fetching errror users", error);
    return [];
  }
}

export async function toggleFollow(targetUserId: string) {
  try {
    const userId = await getDbUserId();

    if (!userId) return;

    if (userId === targetUserId) throw new Error("You cannot follow yourself");

    const existingFollow = await prisma.follows.findUnique({
      where: {
        followerId_followingId: {
          followerId: userId,
          followingId: targetUserId,
        },
      },
    });

    if (existingFollow) {
      // unfollow
      await prisma.follows.delete({
        where: {
          followerId_followingId: {
            followerId: userId,
            followingId: targetUserId,
          },
        },
      });
    } else {
      // follow
      await prisma.$transaction([
        prisma.follows.create({
          data: {
            followerId: userId,
            followingId: targetUserId,
          },
        }),

        prisma.notification.create({
          data: {
            type: "FOLLOW",
            userId: targetUserId, // user being followed
            creatorId: userId, // user following
          },
        }),
      ]);
    }

    revalidatePath("/");
    return { success: true };
  } catch (error) {
    console.log("Error in toggleFollow", error);
    return { success: false, error: "Error toggling follow" };
  }
}
